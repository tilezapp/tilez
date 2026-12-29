import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { PROTOCOL_VERSION, encodeMessage, parseDisplayMessage, type DisplayInfo, type DisplayMessage, type HubMessage, type RefusalReason } from '@tilez/display-protocol';
import { createRateLimit, readJson, sendJson, type PairedClient, type PairingSettingsStore, type PairingStore, type PinGuard, type Route, type ServiceModule } from '@tilez/server-core';
import type { DisplayPages, PageLink } from './display_pages.ts';
import { createDisplayStore } from './display_store.ts';
import { createJoinRequests } from './join_requests.ts';

// Tilez Hub's displays (docs/specs/displays.md): touchscreens without a browser, which join the hub
// and show a page it runs for each. Here: their own WebSocket, joining by the hub's pairing mode
// (DY-12), and for the admin page the displays and the requests to join (DY-13, DY-14). The protocol
// is @tilez/display-protocol's (its README).

export const DISPLAY_PATH = '/display';

/** A connection that says nothing is closed after this. */
const HELLO_WITHIN_MS = 10_000;
/** How often the displays in are checked to be still paired: one removed on the admin page is turned away (DY-14). */
const CHECK_EVERY_MS = 5_000;
/** New connections per address, per minute. */
const CONNECTIONS_PER_ADDRESS = 30;
const CONNECTION_WINDOW_MS = 60_000;
/**
 * How many displays a hub shows at once (DY-23), each a page in Chromium of 120 to 370 MB: few, until
 * it is measured on a Raspberry Pi.
 */
const MAX_DISPLAYS = 2;
/** A display's messages are small; pictures go the other way. */
const MAX_MESSAGE_BYTES = 64 * 1024;

export interface DisplaysOptions {
    pairing: PairingStore;
    settings: PairingSettingsStore;
    /** The PIN's guard, shared with the pairing module (hub-pairing HP-9). */
    pins: PinGuard;
    log: (message: string) => void;
    /** How often the displays in are checked to be still paired; for the tests. */
    checkEveryMs?: number;
    /** The page each display shows (DY-20); none, and a display gets no pictures. */
    pages?: DisplayPages;
}

/** How far a display's connection got. */
type Phase =
    | { readonly kind: 'hello' }
    | { readonly kind: 'pin'; readonly display: DisplayInfo }
    | { readonly kind: 'code'; readonly display: DisplayInfo; readonly code: string | undefined }
    | { readonly kind: 'in'; readonly client: PairedClient };

/** A display's name where it joins: its board and the end of its id ("4B display e5f6", DY-14); the admin may rename it. */
export const displayNameOf = (display: DisplayInfo) : string => `${display.board.toUpperCase()} display ${display.id.slice(-4)}`;

export function createDisplaysModule(options: DisplaysOptions) : ServiceModule {
    const { pairing, settings, pins, log, checkEveryMs = CHECK_EVERY_MS, pages } = options;
    const server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    const store = createDisplayStore((id) => pairing.clientDir(id));
    const requests = createJoinRequests();
    const connections = createRateLimit(CONNECTIONS_PER_ADDRESS, CONNECTION_WINDOW_MS);
    /** The displays in, by client id: one connection each. */
    const online = new Map<string, WebSocket>();
    /** The displays that wait for Allow, by the code they show: what Allow does. */
    const waiting = new Map<string, () => Promise<void>>();
    const checking = setInterval(() => void turnAwayRemoved(), checkEveryMs);

    checking.unref();

    async function turnAwayRemoved() : Promise<void> {
        for (const [id, socket] of online) {
            if (!(await pairing.stillPaired(id))) {
                online.delete(id);
                pages?.left(id, { now: true });
                socket.send(encodeMessage({ type: 'refused', reason: 'removed' }));
                socket.close(1000, 'removed');
                log(`displays: turned away ${id}: it was removed`);
            }
        }
    }

    function serve(socket: WebSocket, address: string) : void {
        let phase: Phase = { kind: 'hello' };
        /** Its page's pictures and touches, once it is in. */
        let link: PageLink | undefined;
        let queue = Promise.resolve();
        const helloTimer = setTimeout(() => socket.close(1008, 'no hello'), HELLO_WITHIN_MS);

        const send = (message: HubMessage) : void => {
            if (socket.readyState === socket.OPEN) {
                socket.send(encodeMessage(message));
            }
        };

        const refuse = (reason: RefusalReason, { close }: { close: boolean }) : void => {
            send({ type: 'refused', reason });

            if (close) {
                socket.close(1000, reason);
            }
        };

        const welcome = (client: PairedClient, display: DisplayInfo) : void => {
            if (!online.has(client.id) && online.size >= MAX_DISPLAYS) {
                log(`displays: turned away "${client.name}": this hub shows ${MAX_DISPLAYS} displays at once (${client.id}, ${address})`);

                return refuse('full', { close: true });
            }

            phase = { kind: 'in', client };
            store.saw(client.id, display);
            // One connection per display: the newer one, after a drop of the Wi-Fi.
            online.get(client.id)?.close(1000, 'connected again');
            online.set(client.id, socket);
            send({ type: 'welcome', protocol: PROTOCOL_VERSION, name: client.name });
            pages?.open(client, { width: display.width, height: display.height }, store.get(client.id)?.dashboard);
            link = pages?.attach(client.id, (frame) => {
                if (socket.readyState === socket.OPEN) {
                    socket.send(frame);
                }
            });
            log(`displays: "${client.name}" is in (${client.id}, ${address})`);
        };

        const join = async (display: DisplayInfo, how: string) : Promise<void> => {
            const paired = await pairing.pairWithoutCode(displayNameOf(display), new Date(), 'display');

            send({ type: 'joined', token: paired.token });
            log(`displays: "${paired.client.name}" joined ${how} (${paired.client.id}, ${address})`);
            welcome(paired.client, display);
        };

        const askToJoin = (display: DisplayInfo) : void => {
            const request = requests.add(display, address, Date.now(), () => {
                waiting.delete(request.code);

                if (phase.kind === 'code') {
                    phase = { kind: 'code', display, code: undefined };
                    refuse('lapsed', { close: false });
                }
            });

            phase = { kind: 'code', display, code: request.code };
            waiting.set(request.code, () => join(display, 'allowed on the admin page'));
            send({ type: 'joining', mode: 'code', code: request.code });
            log(`displays: a display asks to join, showing ${request.code} (${address})`);
        };

        async function handle(message: DisplayMessage) : Promise<void> {
            switch (message.type) {
                case 'hello': {
                    clearTimeout(helloTimer);

                    if (phase.kind !== 'hello') {
                        return;
                    }

                    if (message.protocol !== PROTOCOL_VERSION) {
                        return refuse('protocol', { close: true });
                    }

                    if (message.token !== undefined) {
                        const client = await pairing.authenticate(message.token);

                        return client?.kind === 'display' ? welcome(client, message.display) : refuse('removed', { close: true });
                    }

                    const mode = settings.get().mode;

                    if (mode === 'open') {
                        return join(message.display, 'without a code (open pairing)');
                    }

                    if (mode === 'pin') {
                        phase = { kind: 'pin', display: message.display };

                        return send({ type: 'joining', mode: 'pin' });
                    }

                    return askToJoin(message.display);
                }

                case 'join': {
                    if (phase.kind === 'pin') {
                        const now = Date.now();
                        const pin = settings.get().pin;

                        if (pins.isBlocked(address, now)) {
                            return refuse('pin', { close: false });
                        }

                        if (message.pin !== undefined && pin !== undefined && pins.matches(message.pin, pin)) {
                            return join(phase.display, 'with the PIN');
                        }

                        pins.noteWrong(address, now);
                        log(`displays: a wrong PIN (${address})`);

                        return refuse('pin', { close: false });
                    }

                    // Its request lapsed: it asks again, with a new code.
                    if (phase.kind === 'code' && phase.code === undefined) {
                        return askToJoin(phase.display);
                    }

                    return;
                }

                case 'touch':
                    return link?.touch(message.phase, message.x, message.y);

                case 'drawn':
                    return link?.drawn(message.picture);
            }
        }

        socket.on('message', (data, isBinary) => {
            if (isBinary) {
                return;
            }

            const parsed = parseDisplayMessage(String(data));

            if (!parsed.ok) {
                log(`displays: dropped a message from ${address}: ${parsed.reason}`);

                return;
            }

            queue = queue.then(() => handle(parsed.message)).catch((error: unknown) => {
                log(`displays: a ${parsed.message.type} from ${address} failed: ${error instanceof Error ? error.message : String(error)}`);
            });
        });

        socket.on('close', () => {
            clearTimeout(helloTimer);
            link?.detach();

            if (phase.kind === 'in' && online.get(phase.client.id) === socket) {
                online.delete(phase.client.id);
                pages?.left(phase.client.id, { now: false });
                log(`displays: "${phase.client.name}" went (${phase.client.id})`);
            }

            if (phase.kind === 'code' && phase.code !== undefined) {
                requests.drop(phase.code);
                waiting.delete(phase.code);
            }
        });
    }

    async function listed() : Promise<unknown> {
        const displays = (await pairing.clients()).filter((client) => client.kind === 'display').map((client) => {
            const record = store.get(client.id);

            return { id: client.id, name: client.name, online: online.has(client.id), lastSeen: client.lastSeen, ...record };
        });
        const asking = requests.list().map(({ code, display, since }) => ({ code, board: display.board, firmware: display.firmware, id: display.id, since: new Date(since).toISOString() }));

        return { displays, requests: asking };
    }

    const routes: Route[] = [
        {
            method: 'GET',
            path: '/api/displays',
            permission: 'devices.admin',
            browserOnly: true,
            handle: async ({ reply }) => sendJson(reply, 200, await listed()),
        },
        // Allow: the display that shows this code joins (DY-12).
        {
            method: 'POST',
            path: '/api/displays/requests/',
            permission: 'devices.admin',
            browserOnly: true,
            handle: async ({ reply, url }) => {
                const request = requests.take(decodeURIComponent(url.pathname.slice('/api/displays/requests/'.length)));
                const allow = request ? waiting.get(request.code) : undefined;

                if (!request || !allow) {
                    return sendJson(reply, 404, { error: 'No display asks to join with that code: it may have lapsed.' });
                }

                waiting.delete(request.code);
                await allow();
                sendJson(reply, 200, { allowed: request.code });
            },
        },
        // Change dashboard: by its id, or none (DY-13).
        {
            method: 'PUT',
            path: '/api/displays/dashboard/',
            permission: 'devices.admin',
            browserOnly: true,
            handle: ({ request, reply, url }) => {
                const id = decodeURIComponent(url.pathname.slice('/api/displays/dashboard/'.length));
                const body = readJson(request) as { dashboard?: unknown } | undefined;
                const dashboard = body?.dashboard;

                if (dashboard !== null && typeof dashboard !== 'string') {
                    return sendJson(reply, 400, { error: 'A dashboard\'s id is needed, or null for none.' });
                }

                if (!store.setDashboard(id, dashboard ?? undefined)) {
                    return sendJson(reply, 404, { error: 'This hub has no such display.' });
                }

                pages?.show(id, dashboard ?? undefined);
                log(`displays: ${id} shows ${dashboard === null ? 'no dashboard' : `the dashboard ${dashboard}`}`);
                sendJson(reply, 200, { dashboard });
            },
        },
    ];

    return {
        name: 'displays',
        routes,
        deviceUpgrades: {
            [DISPLAY_PATH]: {
                connect({ request, socket, head, remoteAddress }) {
                    if (!connections.take(remoteAddress)) {
                        return refuseUpgrade(socket, '429 Too Many Requests');
                    }

                    server.handleUpgrade(request, socket, head, (connected) => serve(connected, remoteAddress));
                },
            },
        },
        async close() {
            clearInterval(checking);
            requests.clear();
            await pages?.close();

            for (const socket of server.clients) {
                socket.close(1001, 'the hub stops');
            }

            server.close();
        },
    };
}

function refuseUpgrade(socket: Duplex, status: string) : void {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

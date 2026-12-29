import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { createNodeBridgeHost } from '@tilez/bridge-node';
import { configList, createRateLimit, type PairingStore, type ServiceModule, type UpgradeContext } from '@tilez/server-core';
import { reportOf, type Presence, type Showing } from '../presence/presence.ts';
import { createNetworkPolicy, isAllowedAddress, type NetworkPolicy } from './network_policy.ts';

// The bridge module: the native bridge for browsers, over one binary WebSocket per page at /bridge
// (decision §11). Each connection gets its own Node bridge host, the one the Electron shell uses
// (@tilez/bridge-node), with the paired browser's own storage, so each browser keeps its own
// dashboard (the owner's choice, 2026-10-15), and with the network policy on every connection.
// Besides the bridge's binary frames, a page sends a text message when it shows another of the
// hub's dashboards (`showingOf`), which the hub's presence keeps while the connection is open
// (hub-usability.md HB-18); the hub sends one when one of its dashboards is saved (HB-4).

export const BRIDGE_PATH = '/bridge';
/** WebSocket close code: the browser is not paired (any more); the page goes to pairing. */
export const NOT_PAIRED_CLOSE_CODE = 4401;

/** At most this many pages per browser at once (each tab is one). */
const MAX_CONNECTIONS_PER_CLIENT = 8;
const CONNECTIONS_PER_MINUTE = 60;
/** A frame is at most a storage write of a driver module; 16 MiB is far above any. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
/** How often open connections check that their browser is still paired (a revoke from the command line). */
const PAIRED_CHECK_MS = 5_000;
/** A page's text message is a dashboard's name in a little JSON: at most this many characters. */
const MAX_TEXT_LENGTH = 1024;

/**
 * A page's text message: `{ "type": "showing", "dashboard": "<name>" }`, without `dashboard` when it
 * shows none of the hub's dashboards. Null for anything else.
 */
export function showingOf(text: string) : Showing | null {
    if (text.length > MAX_TEXT_LENGTH) {
        return null;
    }

    try {
        const { type, ...rest } = JSON.parse(text) as Record<string, unknown>;
        const report = type === 'showing' ? reportOf(rest) : null;

        return report && report.away === undefined ? report : null;
    } catch {
        return null;
    }
}

/**
 * The browser's operating system as its User-Agent names it, for `device.info`: "Windows NT 10.0",
 * "Android 14", "CPU OS 17_0 like Mac OS X". A browser may say anything here; it is only shown.
 */
export function browserSystem(userAgent: string | undefined) : string {
    const parts = /\(([^)]+)\)/.exec(userAgent ?? '')?.[1]?.split(';').map((part) => part.trim()) ?? [];

    return (parts.find((part) => /Windows|Android|CPU (iPhone )?OS|Mac OS X|CrOS/.test(part)) ?? parts[0] ?? 'unknown').slice(0, 60);
}

/** Where a browser kept a dashboard and its source in its storage: its own, and each tab's (the app's dashboard.ts). */
const COPY_FILE = 'dashboard.json';
const SOURCE_FILE = 'dashboard-source.json';
const TABS_FOLDER = 'tabs';

/**
 * The copies of the hub's dashboards that browsers kept in their storage, before they loaded them
 * from the hub each time (hub-usability.md HB-8), with the credentials in them: removed, each where
 * the source beside it says it is the hub's. Copies of a dashboard from a web address, or of the
 * browser's own, stay. Returns how many it removed.
 */
export async function removeBrowserCopies(pairing: PairingStore) : Promise<number> {
    let removed = 0;

    for (const client of await pairing.clients()) {
        if (client.kind !== 'browser') {
            continue;
        }

        const storage = path.join(pairing.clientDir(client.id), 'storage');
        const tabs = path.join(storage, TABS_FOLDER);
        const folders = [storage, ...(existsSync(tabs) ? readdirSync(tabs).map((tab) => path.join(tabs, tab)) : [])];

        for (const folder of folders) {
            if (isHubSource(path.join(folder, SOURCE_FILE)) && existsSync(path.join(folder, COPY_FILE))) {
                rmSync(path.join(folder, COPY_FILE), { force: true });
                removed++;
            }
        }
    }

    return removed;
}

function isHubSource(file: string) : boolean {
    try {
        return (JSON.parse(readFileSync(file, 'utf8')) as { kind?: unknown }).kind === 'casa';
    } catch {
        return false;
    }
}

export interface BridgeConfig {
    enabled: boolean;
    policy: NetworkPolicy;
}

/** CASA_BRIDGE (on | off, default on), CASA_NET_ALLOW, CASA_NET_DENY. tilez-cloud has no bridge (CS-25): it would relay the internet. */
export function readBridgeConfig(env: Record<string, string | undefined>) : BridgeConfig {
    const switched = env.CASA_BRIDGE ?? 'on';
    if (switched !== 'on' && switched !== 'off') {
        throw new Error(`CASA_BRIDGE must be "on" or "off", not ${JSON.stringify(switched)}`);
    }

    return { enabled: switched === 'on', policy: createNetworkPolicy(configList(env.CASA_NET_ALLOW), configList(env.CASA_NET_DENY)) };
}

export function createBridgeModule(config: BridgeConfig, pairing: PairingStore, log: (message: string) => void, presence?: Presence) : ServiceModule {
    const server = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
    const connections = new Map<WebSocket, string>();
    const connectRate = createRateLimit(CONNECTIONS_PER_MINUTE, 60_000);
    const allowAddress = (address: string) : boolean => isAllowedAddress(config.policy, address);

    const alive = new WeakSet<WebSocket>();
    const timers = [
        setInterval(() => {
            for (const socket of connections.keys()) {
                if (!alive.has(socket)) {
                    socket.terminate();
                    continue;
                }
                alive.delete(socket);
                socket.ping();
            }
        }, PING_INTERVAL_MS),
        setInterval(() => {
            void (async () => {
                for (const [socket, clientId] of connections) {
                    // A page left open for days keeps its browser's "last seen" current.
                    if (!(await pairing.stillPaired(clientId))) {
                        socket.close(NOT_PAIRED_CLOSE_CODE, 'not paired');
                    }
                }
            })().catch((error: unknown) => log(`bridge: checking the pairings failed: ${error instanceof Error ? error.message : String(error)}`));
        }, PAIRED_CHECK_MS),
    ];
    for (const timer of timers) {
        timer.unref();
    }

    function connect({ request, socket, head, client, remoteAddress }: UpgradeContext) : void {
        const open = [...connections.values()].filter((id) => id === client.id).length;
        if (open >= MAX_CONNECTIONS_PER_CLIENT || !connectRate.take(client.id)) {
            log(`bridge: refused a connection for "${client.name}": too many`);
            socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');

            return;
        }

        const system = browserSystem(request.headers['user-agent']);
        server.handleUpgrade(request, socket, head, (webSocket) => {
            connections.set(webSocket, client.id);
            alive.add(webSocket);
            webSocket.on('pong', () => alive.add(webSocket));
            const page = presence?.openPage(client.id, (text) => {
                if (webSocket.readyState === webSocket.OPEN) {
                    webSocket.send(text);
                }
            });

            const host = createNodeBridgeHost(
                (frame) => {
                    if (webSocket.readyState === webSocket.OPEN) {
                        webSocket.send(frame, { binary: true });
                    }
                },
                {
                    storageRoot: path.join(pairing.clientDir(client.id), 'storage'),
                    allowAddress,
                    deviceInfo: () => ({ platform: 'browser', osVersion: system, model: client.name }),
                    log: (message) => log(`${message} ("${client.name}")`),
                },
            );
            log(`bridge: "${client.name}" connected (${remoteAddress})`);

            webSocket.on('message', (data, isBinary) => {
                const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);

                if (!isBinary) {
                    const showing = showingOf(bytes.toString('utf8'));

                    if (!showing) {
                        webSocket.close(1003, 'binary frames, or what the page shows');

                        return;
                    }

                    page?.show(showing.dashboard);

                    return;
                }

                host.receive(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
            });
            webSocket.on('close', () => {
                connections.delete(webSocket);
                page?.close();
                host.closeAll();
                log(`bridge: "${client.name}" disconnected`);
            });
            webSocket.on('error', (error) => log(`bridge: "${client.name}": ${error.message}`));
        });
    }

    return {
        name: 'bridge',
        upgrades: { [BRIDGE_PATH]: { permission: 'bridge', connect } },
        close() {
            for (const timer of timers) {
                clearInterval(timer);
            }
            for (const socket of connections.keys()) {
                socket.terminate();
            }
            server.close();
        },
    };
}

import { FrameType, HOST_EVENT_CHANNEL, encodeFrame, type FrameTransport, type HostEvent } from '@tilez/bridge';

// A browser's bridge: one binary WebSocket to /bridge on the companion server that served the page
// (decision §11). The connection can drop (the server restarts, the Wi-Fi goes, a phone suspends
// the tab): the client is told (`onReset`) so whatever was open fails, and the transport connects
// again with back-off. A browser the server no longer knows goes to the pairing page.
//
// The browser is its own host for lifecycle: the page's visibility becomes the foreground and
// background events the shells send.
//
// Besides the bridge's frames, the page tells the hub which of its dashboards it shows
// (`tellShowing`, hub-usability.md HB-18) in a text message, and again each time it connects again:
// the hub keeps it only while the connection is open. The hub tells the page, in one too, when one of
// its dashboards is saved, renamed or deleted (`onHubWord`, HB-4, HB-6, HB-7).
//
// A page that is left, or kept in the browser's back/forward cache, closes its connection
// (`pagehide`): a page in that cache should hold none, and Chrome was seen keeping it open there
// (worklog 2026-12-16-hub-presence), so that the hub went on counting what the page had shown. Back
// from the cache (`pageshow`), it connects again.

/** The server closes with this when the browser is not paired (any more). */
export const NOT_PAIRED_CLOSE_CODE = 4401;
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
/** Frames waiting for the connection; more means the server is gone and the app keeps asking. */
const MAX_QUEUED_FRAMES = 1_000;

interface SocketLike {
    binaryType: string;
    readonly readyState: number;
    send(data: ArrayBuffer | Uint8Array | string) : void;
    close() : void;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: ((event: { code: number }) => void) | null;
}

/** What the transport uses of the page; a parameter so that tests can stand in for it. */
export interface BrowserPage {
    WebSocket: new (url: string) => SocketLike;
    location: { protocol: string; host: string; assign(url: string) : void };
    document?: { visibilityState: string; addEventListener(type: 'visibilitychange', listener: () => void) : void };
    /** The window's: `pagehide` and `pageshow`, for the back/forward cache. */
    addEventListener?(type: 'pagehide' | 'pageshow', listener: (event: { persisted?: boolean }) => void) : void;
    fetch(url: string) : Promise<{ ok: boolean; json() : Promise<unknown> }>;
    setTimeout(callback: () => void, ms: number) : unknown;
    clearTimeout(timer: unknown) : void;
}

const OPEN = 1;

/** What the hub says of one of its dashboards: saved, with its new version, renamed, or deleted; with its id. */
export type HubWord =
    | { type: 'changed'; dashboard: string; version: string; id?: string | undefined }
    | { type: 'renamed'; dashboard: string; from: string; id?: string | undefined }
    | { type: 'deleted'; dashboard: string; id?: string | undefined };

/** The bridge's transport, and the page's word to the hub of which of its dashboards it shows. */
export interface ServerTransport extends FrameTransport {
    /** One of the hub's dashboards, by name; undefined: none of them. */
    tellShowing(dashboard: string | undefined) : void;
    /** The hub says one of its dashboards was saved, renamed or deleted. */
    onHubWord(listener: (word: HubWord) => void) : () => void;
}

/** The hub's text message: `{ "type": "changed" | "renamed" | "deleted", "dashboard", "version" | "from", "id" }`; undefined for any other. */
export function hubWordOf(text: string) : HubWord | undefined {
    try {
        const { type, dashboard, version, from, id } = JSON.parse(text) as Record<string, unknown>;

        if (typeof dashboard !== 'string' || (id !== undefined && typeof id !== 'string')) {
            return undefined;
        }

        const ofId = id === undefined ? {} : { id };

        if (type === 'changed' && typeof version === 'string') {
            return { type, dashboard, version, ...ofId };
        }

        if (type === 'renamed' && typeof from === 'string') {
            return { type, dashboard, from, ...ofId };
        }

        return type === 'deleted' ? { type, dashboard, ...ofId } : undefined;
    } catch {
        return undefined;
    }
}

/** The companion server's bridge for a page it served; null for a page from anywhere else. */
export function serverTransport(page: BrowserPage) : ServerTransport | null {
    const { location } = page;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') {
        return null;
    }

    const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/bridge`;
    const frameListeners = new Set<(frame: Uint8Array) => void>();
    const resetListeners = new Set<(reason: string) => void>();
    const wordListeners = new Set<(word: HubWord) => void>();
    let socket: SocketLike | undefined;
    let queue: Uint8Array[] = [];
    let delay = RECONNECT_MIN_MS;
    let timer: unknown;
    let leaving = false;
    /** What the page said it shows, as the text message that says it; undefined until it says. */
    let showing: string | undefined;
    /** Left, or in the back/forward cache: no connection until it comes back. */
    let isHidden = false;

    const emit = (frame: Uint8Array) : void => {
        for (const listener of [...frameListeners]) {
            listener(frame);
        }
    };

    function goToPairing() : void {
        leaving = true;
        page.location.assign('/pair');
    }

    /**
     * Whether the server has a bridge at all; undefined when it cannot be asked or does not say.
     * tilez-cloud has none (casa-server CS-25): its pages (the cloud page, the account pages) are for
     * browsers that need not be paired, and use no bridge.
     */
    async function hasBridge() : Promise<boolean | undefined> {
        try {
            const response = await page.fetch('/api/server');
            const offers = ((await response.json()) as { offers?: unknown }).offers;

            return Array.isArray(offers) ? offers.includes('bridge') : undefined;
        } catch {
            return undefined;
        }
    }

    /** Whether the server still knows this browser; undefined when it cannot be asked. */
    async function isPaired() : Promise<boolean | undefined> {
        try {
            const response = await page.fetch('/api/session');
            const session = (await response.json()) as { paired?: unknown };

            return typeof session.paired === 'boolean' ? session.paired : undefined;
        } catch {
            return undefined;
        }
    }

    function reconnectLater() : void {
        timer = page.setTimeout(() => {
            timer = undefined;
            connect();
        }, delay);
        delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    }

    function connect() : void {
        if (leaving || socket || isHidden) {
            return;
        }

        const current = new page.WebSocket(url);
        current.binaryType = 'arraybuffer';
        socket = current;
        current.onopen = () => {
            delay = RECONNECT_MIN_MS;
            for (const frame of queue.splice(0)) {
                current.send(frame);
            }
            if (showing !== undefined) {
                current.send(showing);
            }
        };
        current.onmessage = (event) => {
            if (event.data instanceof ArrayBuffer) {
                emit(new Uint8Array(event.data));

                return;
            }

            const word = typeof event.data === 'string' ? hubWordOf(event.data) : undefined;

            if (word) {
                for (const listener of [...wordListeners]) {
                    listener(word);
                }
            }
        };
        current.onclose = (event) => {
            socket = undefined;
            // Frames for the lost connection: the reset fails what they were for.
            queue = [];
            const notPaired = event.code === NOT_PAIRED_CLOSE_CODE;
            for (const listener of [...resetListeners]) {
                listener(notPaired ? 'this browser is not paired' : `connection closed (${event.code})`);
            }
            if (notPaired) {
                return goToPairing();
            }

            // A refused WebSocket shows the page no status: a server without a bridge is left alone;
            // otherwise the session says whether it was the pairing.
            void (async () => {
                if ((await hasBridge()) === false) {
                    leaving = true;

                    return;
                }

                if ((await isPaired()) === false) {
                    goToPairing();
                } else {
                    reconnectLater();
                }
            })();
        };
    }

    // Back in front: try at once instead of waiting out the back-off.
    page.document?.addEventListener('visibilitychange', () => {
        const state: HostEvent['state'] = page.document?.visibilityState === 'visible' ? 'foreground' : 'background';
        emit(encodeFrame({ type: FrameType.Event, channelId: HOST_EVENT_CHANNEL, payload: new TextEncoder().encode(JSON.stringify({ type: 'lifecycle', state })) }));
        if (state === 'foreground' && !socket && timer !== undefined) {
            page.clearTimeout(timer);
            timer = undefined;
            delay = RECONNECT_MIN_MS;
            connect();
        }
    });

    page.addEventListener?.('pagehide', () => {
        isHidden = true;

        if (timer !== undefined) {
            page.clearTimeout(timer);
            timer = undefined;
        }

        const current = socket;

        if (!current) {
            return;
        }

        // Closed on purpose: none of what a lost connection sets off.
        socket = undefined;
        current.onclose = null;
        current.onmessage = null;
        current.close();
        queue = [];

        for (const listener of [...resetListeners]) {
            listener('the page was left');
        }
    });

    page.addEventListener?.('pageshow', () => {
        if (!isHidden) {
            return;
        }

        isHidden = false;
        delay = RECONNECT_MIN_MS;
        connect();
    });

    connect();

    return {
        post(frame) {
            if (socket?.readyState === OPEN) {
                return socket.send(frame);
            }
            if (queue.length >= MAX_QUEUED_FRAMES) {
                throw new Error('bridge: not connected to the server');
            }

            queue.push(frame);
            // While a reconnect waits out its back-off, the frame waits with it.
            if (timer === undefined) {
                connect();
            }
        },
        onFrame(listener) {
            frameListeners.add(listener);

            return () => frameListeners.delete(listener);
        },
        onReset(listener) {
            resetListeners.add(listener);

            return () => resetListeners.delete(listener);
        },

        tellShowing(dashboard) {
            showing = JSON.stringify({ type: 'showing', ...(dashboard === undefined ? {} : { dashboard }) });

            if (socket?.readyState === OPEN) {
                socket.send(showing);
            }
        },

        onHubWord(listener) {
            wordListeners.add(listener);

            return () => wordListeners.delete(listener);
        },
    };
}

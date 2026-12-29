import WebSocket from 'ws';

// The Chrome DevTools Protocol over one WebSocket to the browser, as the hub drives the displays'
// pages (docs/specs/displays.md DY-20): commands answered by id, events to the listeners, and the
// pages' sessions on the same connection (`Target.attachToTarget` with `flatten`).

export interface CdpEvent {
    readonly method: string;
    readonly params: Readonly<Record<string, unknown>>;
    /** The page's session, for an event of a page. */
    readonly sessionId?: string;
}

/** How long a command may take before it is given up. */
const COMMAND_TIMEOUT_MS = 30_000;

export class Cdp {
    readonly #socket: WebSocket;
    readonly #pending = new Map<number, { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
    readonly #listeners = new Set<(event: CdpEvent) => void>();
    readonly #closed: Promise<void>;
    #nextId = 1;

    private constructor(socket: WebSocket) {
        this.#socket = socket;
        this.#closed = new Promise((resolve) => socket.once('close', () => resolve()));
        socket.on('message', (data) => this.#receive(String(data)));
        socket.once('close', () => {
            for (const pending of this.#pending.values()) {
                clearTimeout(pending.timer);
                pending.reject(new Error('the browser\'s connection closed'));
            }

            this.#pending.clear();
        });
    }

    /** Connects to the browser's DevTools endpoint, `ws://127.0.0.1:<port>/devtools/browser/<id>`. */
    static connect(url: string) : Promise<Cdp> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(url, { maxPayload: 256 * 1024 * 1024 });

            socket.once('open', () => resolve(new Cdp(socket)));
            socket.once('error', (error) => reject(new Error(`could not reach the browser's DevTools: ${error.message}`)));
        });
    }

    /** A command to the browser, or to a page with its session; its result, or its error. */
    send<T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string) : Promise<T> {
        const id = this.#nextId++;

        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new Error(`${method}: no answer from the browser within ${COMMAND_TIMEOUT_MS / 1000} s`));
            }, COMMAND_TIMEOUT_MS);

            this.#pending.set(id, { resolve: (result) => resolve(result as T), reject, timer });
            this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }), (error) => {
                if (error) {
                    clearTimeout(timer);
                    this.#pending.delete(id);
                    reject(new Error(`${method}: not sent: ${error.message}`));
                }
            });
        });
    }

    /** Every event, the pages' too; returns what stops the listening. */
    onEvent(listener: (event: CdpEvent) => void) : () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    closed() : Promise<void> {
        return this.#closed;
    }

    close() : void {
        this.#socket.close();
    }

    #receive(text: string) : void {
        const message = JSON.parse(text) as { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

        if (message.id !== undefined) {
            const pending = this.#pending.get(message.id);

            if (pending) {
                clearTimeout(pending.timer);
                this.#pending.delete(message.id);

                if (message.error) {
                    pending.reject(new Error(message.error.message ?? 'the browser refused the command'));
                } else {
                    pending.resolve(message.result ?? {});
                }
            }

            return;
        }

        if (message.method !== undefined) {
            const event: CdpEvent = { method: message.method, params: message.params ?? {}, ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }) };

            for (const listener of this.#listeners) {
                listener(event);
            }
        }
    }
}

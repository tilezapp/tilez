import type { DataSource, Driver, Host, HostFetchInit, HostResponse, HostStream, HostTcpSocket, HostWebSocket, HostWsMessage } from '@tilez/driver-sdk';
import type { DriverCode, DriverQuestion, HostCall, HostCallResults, HttpCall, PageMessage, WorkerMessage, WorkerScope } from '../messages.ts';

/**
 * The Worker side of the driver host (`@tilez/driver-host/worker`): runs one driver and gives it a
 * `Host` whose every call is a message to the page. An installed driver's code arrives as text and
 * is imported from a blob URL inside the Worker, so the sandbox's policy applies to it.
 */

declare const TextEncoder: new () => { encode(text: string) : Uint8Array };
declare const TextDecoder: new () => { decode(bytes: Uint8Array) : string };
declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const Blob: new (parts: string[], options: { type: string }) => object;
declare const URL: { createObjectURL(blob: object) : string; revokeObjectURL(url: string) : void };

export interface WorkerRuntimeOptions {
    /** The built-in drivers by name. */
    builtIn(name: string) : Driver | undefined;
    /** Default: the Worker's global scope. */
    scope?: WorkerScope;
}

const describe = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

function isDriver(value: unknown) : value is Driver {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const candidate = value as Record<string, unknown>;

    return ['init', 'register', 'read', 'dispose'].every((name) => typeof candidate[name] === 'function');
}

async function importDriverModule(code: string) : Promise<Driver> {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
        const module = (await import(/* @vite-ignore */ url)) as { default?: unknown };
        if (typeof module.default !== 'function') {
            throw new Error('the driver module has no default export that creates the driver');
        }

        const driver: unknown = (module.default as () => unknown)();
        if (!isDriver(driver)) {
            throw new Error('the driver module created something that is not a driver');
        }

        return driver;
    } finally {
        URL.revokeObjectURL(url);
    }
}

interface SocketListeners {
    message: Set<(data: HostWsMessage) => void>;
    close: Set<(reason?: string) => void>;
}

export function runDriverWorker(options: WorkerRuntimeOptions) : void {
    const scope = options.scope ?? (globalThis as unknown as WorkerScope);
    const pendingCalls = new Map<number, { resolve(value: unknown) : void; reject(error: Error) : void }>();
    const sockets = new Map<number, SocketListeners>();
    const sources = new Map<string, DataSource>();
    /** Readings being read and sent; a refresh is reported done only after them. */
    const publishing = new Set<Promise<void>>();
    let nextCallId = 1;
    let driver: Driver | undefined;
    /** Set by the init message, which the page always sends first. */
    let ready: Promise<void> | undefined;
    let initFailure: string | undefined;

    const post = (message: WorkerMessage, transfer: ArrayBuffer[] = []) : void => scope.postMessage(message, transfer);
    const log = (message: string) : void => post({ type: 'log', message });

    const callPage = <K extends HostCall['op']>(call: Extract<HostCall, { op: K }>, transfer: ArrayBuffer[] = []) : Promise<HostCallResults[K]> => {
        const id = nextCallId++;

        return new Promise<HostCallResults[K]>((resolve, reject) => {
            pendingCalls.set(id, { resolve: resolve as (value: unknown) => void, reject });
            post({ type: 'call', id, call }, transfer);
        });
    };

    const listenTo = (socket: number) : SocketListeners => {
        const listeners: SocketListeners = { message: new Set(), close: new Set() };
        sockets.set(socket, listeners);

        return listeners;
    };
    const subscribe = <T>(set: Set<T>, listener: T) : (() => void) => {
        set.add(listener);

        return () => set.delete(listener);
    };

    const toResponse = (result: HostCallResults['fetch']) : HostResponse => {
        const text = async () : Promise<string> => new TextDecoder().decode(result.body);

        return {
            ok: result.status >= 200 && result.status < 300,
            status: result.status,
            headers: result.headers,
            text,
            json: async () => JSON.parse(await text()) as unknown,
            bytes: async () => result.body.slice(),
        };
    };

    const publish = async (source: DataSource) : Promise<void> => {
        try {
            const readings = (await driver?.read(source)) ?? null;
            post({ type: 'readings', sourceId: source.id, readings });
        } catch (error) {
            log(`read of ${source.id} failed: ${describe(error)}`);
        }
    };

    /** A request as the page takes it, and the body's buffer to transfer. */
    const httpCall = (url: string, init: HostFetchInit) : { call: HttpCall; transfer: ArrayBuffer[] } => {
        const body = typeof init.body === 'string' ? new TextEncoder().encode(init.body) : init.body?.slice();

        return {
            call: {
                url,
                method: init.method ?? 'GET',
                headers: init.headers ?? {},
                ...(body ? { body } : {}),
                ...(init.timeoutMs !== undefined ? { timeoutMs: init.timeoutMs } : {}),
                ...(init.redirect === 'manual' ? { redirect: 'manual' as const } : {}),
                ...(init.tls ? { tls: init.tls } : {}),
            },
            transfer: body ? [body.buffer as ArrayBuffer] : [],
        };
    };

    const host: Host = {
        async fetch(url, init = {}) {
            const { call, transfer } = httpCall(url, init);

            return toResponse(await callPage<'fetch'>({ op: 'fetch', ...call }, transfer));
        },
        async stream(url, init = {}) {
            const { call, transfer } = httpCall(url, init);
            const opened = await callPage<'stream'>({ op: 'stream', ...call }, transfer);
            const listeners = listenTo(opened.socket);
            const stream: HostStream = {
                status: opened.status,
                headers: opened.headers,
                onData: (listener) =>
                    subscribe(listeners.message, (data: HostWsMessage) => listener(typeof data === 'string' ? new TextEncoder().encode(data) : data)),
                onClose: (listener) => subscribe(listeners.close, listener),
                close: async () => {
                    await callPage<'socket.close'>({ op: 'socket.close', socket: opened.socket });
                },
            };

            return stream;
        },
        async ws(url, wsOptions = {}) {
            const opened = await callPage<'ws.open'>({
                op: 'ws.open',
                url,
                ...(wsOptions.headers ? { headers: wsOptions.headers } : {}),
                ...(wsOptions.protocols ? { protocols: wsOptions.protocols } : {}),
            });
            const listeners = listenTo(opened.socket);
            const socket: HostWebSocket = {
                protocol: opened.protocol,
                send: async (message) => {
                    await callPage<'socket.send'>({ op: 'socket.send', socket: opened.socket, data: message });
                },
                close: async () => {
                    await callPage<'socket.close'>({ op: 'socket.close', socket: opened.socket });
                },
                onMessage: (listener) => subscribe(listeners.message, listener),
                onClose: (listener) => subscribe(listeners.close, listener),
            };

            return socket;
        },
        async tcp(hostName, port) {
            const opened = await callPage<'tcp.open'>({ op: 'tcp.open', host: hostName, port });
            const listeners = listenTo(opened.socket);
            const socket: HostTcpSocket = {
                send: async (data) => {
                    await callPage<'socket.send'>({ op: 'socket.send', socket: opened.socket, data });
                },
                close: async () => {
                    await callPage<'socket.close'>({ op: 'socket.close', socket: opened.socket });
                },
                onData: (listener) =>
                    subscribe(listeners.message, (data: HostWsMessage) => listener(typeof data === 'string' ? new TextEncoder().encode(data) : data)),
                onClose: (listener) => subscribe(listeners.close, listener),
            };

            return socket;
        },
        storage: {
            get: async (key) => (await callPage<'storage.get'>({ op: 'storage.get', key })).value ?? undefined,
            set: async (key, value) => {
                await callPage<'storage.set'>({ op: 'storage.set', key, value });
            },
            remove: async (key) => {
                await callPage<'storage.remove'>({ op: 'storage.remove', key });
            },
        },
        notify(source) {
            const sending = publish(source);
            publishing.add(sending);
            void sending.finally(() => publishing.delete(sending));
        },
        fail: (source, reason) => post({ type: 'failed', sourceId: source.id, reason }),
        log,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };

    const init = async (code: DriverCode, config: Record<string, unknown>) : Promise<void> => {
        let created: Driver | undefined;
        if (code.kind === 'builtIn') {
            created = options.builtIn(code.name);
            if (!created) {
                throw new Error(`no built-in driver named "${code.name}"`);
            }
        } else {
            created = await importDriverModule(code.code);
        }

        await created.init(config, host);
        driver = created;
    };

    /** Refreshes the sources the page's scheduler says are due, then reports the call done. */
    const refresh = async (id: number, sourceIds: readonly string[]) : Promise<void> => {
        const due = sourceIds.flatMap((sourceId) => {
            const source = sources.get(sourceId);

            return source ? [source] : [];
        });
        const failAll = (reason: string) : void => {
            for (const source of due) {
                post({ type: 'failed', sourceId: source.id, reason });
            }
        };

        try {
            await ready;
            if (initFailure !== undefined) {
                failAll(`the driver did not start: ${initFailure}`);
            } else if (driver?.refresh) {
                await driver.refresh(due);
            }
        } catch (error) {
            failAll(describe(error));
        }
        // Readings are read asynchronously; the page must have them before it hears the call is done.
        await Promise.allSettled([...publishing]);
        post({ type: 'refreshed', id });
    };

    /** Runs a command for a source and reports the outcome. */
    const command = async (id: number, sourceId: string, name: string, arg: unknown) : Promise<void> => {
        try {
            await ready;
            if (initFailure !== undefined) {
                throw new Error(`the driver did not start: ${initFailure}`);
            }

            const source = sources.get(sourceId);
            if (!source) {
                throw new Error(`no source ${sourceId}`);
            }

            const done = driver?.command ? await driver.command(name, arg, source) : false;
            post({ type: 'commanded', id, ok: true, done });
        } catch (error) {
            post({ type: 'commanded', id, ok: false, error: describe(error) });
        }
    };

    /** The driver's answer to a question about its sources; one it does not offer fails, saying so. */
    const answerOf = async (question: DriverQuestion) : Promise<unknown> => {
        if (question.kind === 'test' && initFailure !== undefined) {
            return { ok: false, reason: initFailure };
        }
        if (initFailure !== undefined) {
            throw new Error(`the driver did not start: ${initFailure}`);
        }

        switch (question.kind) {
            case 'choices':
                if (driver?.choices) {
                    return question.path === undefined ? driver.choices(question.parameter, question.chosen) : driver.choices(question.parameter, question.chosen, question.path);
                }
                if (question.parameter === 'device' && driver?.listDevices) {
                    const devices = await driver.listDevices();

                    return devices.map((device) => {
                        const detail = [device.kind, device.place].filter((part) => part !== undefined).join(' · ');

                        return { value: device.id, label: device.name, ...(detail !== '' ? { detail } : {}) };
                    });
                }
                throw new Error(`this driver lists no values for "${question.parameter}"`);
            case 'form':
                if (driver?.describeForm) {
                    return driver.describeForm(question.path, question.chosen);
                }
                throw new Error('this driver gives no forms of its own');
            case 'describe':
                if (driver?.describeSource) {
                    return driver.describeSource(question.options);
                }
                throw new Error('this driver does not describe its sources');
            case 'test':
                if (driver?.test) {
                    return driver.test();
                }
                throw new Error('this driver offers no test');
            case 'receive':
                if (driver?.receive) {
                    return driver.receive(question.request);
                }
                throw new Error('this driver takes no pushes');
        }
    };

    const answer = async (id: number, question: DriverQuestion) : Promise<void> => {
        try {
            await ready;
            post({ type: 'answer', id, ok: true, value: await answerOf(question) });
        } catch (error) {
            post({ type: 'answer', id, ok: false, error: describe(error) });
        }
    };

    scope.onmessage = (event: { data: PageMessage }) => {
        const message = event.data;
        switch (message.type) {
            case 'init':
                ready = init(message.driver, message.config).catch((error: unknown) => {
                    initFailure = describe(error);
                    log(`init failed: ${initFailure}`);
                });
                break;
            case 'register': {
                const { source } = message;
                sources.set(source.id, source);
                void ready?.then(() => driver?.register(source));
                break;
            }
            case 'refresh':
                void refresh(message.id, message.sourceIds);
                break;
            case 'command':
                void command(message.id, message.sourceId, message.name, message.arg);
                break;
            case 'ask':
                void answer(message.id, message.question);
                break;
            case 'reply': {
                const pending = pendingCalls.get(message.id);
                pendingCalls.delete(message.id);
                if (message.ok) {
                    pending?.resolve(message.value);
                } else {
                    pending?.reject(new Error(message.error));
                }
                break;
            }
            case 'socket': {
                const listeners = sockets.get(message.socket);
                if (message.event === 'message') {
                    for (const listener of listeners?.message ?? []) {
                        listener(message.data);
                    }
                } else {
                    sockets.delete(message.socket);
                    for (const listener of listeners?.close ?? []) {
                        listener(message.reason);
                    }
                }
                break;
            }
        }
    };
}

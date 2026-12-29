import type { BrowsedService } from './protocol.ts';
import type {
    AppUpdateStatus,
    Bridge,
    DeviceInfo,
    DeviceSensor,
    HttpRequest,
    HttpResponse,
    TcpChannel,
    Unsubscribe,
    WsChannel,
    SensorReading,
    WsMessage,
} from './types.ts';

// Not part of the ES2023 lib, but present in every runtime the mock runs in.
declare const queueMicrotask: (callback: () => void) => void;

export type MockHttpHandler = (request: HttpRequest) => Promise<{
    status: number;
    headers?: Record<string, string>;
    body?: Uint8Array;
}>;

export interface MockBridgeOptions {
    http?: MockHttpHandler;
    /** What `net.browse` finds, by service type; nothing by default. */
    services?: Readonly<Record<string, BrowsedService[]>>;
    /** What the device can do beyond the mock's platform, OS and model: brightness, sensors. None by default. */
    device?: Pick<DeviceInfo, 'brightness' | 'sensors'>;
    /** The shell's updates (app-updates AU-27). Without it, the mock is a host without them and refuses. */
    updates?: AppUpdateStatus;
}

function emitter<T extends unknown[]>() {
    const listeners = new Set<(...args: T) => void>();

    return {
        on(listener: (...args: T) => void) : Unsubscribe {
            listeners.add(listener);

            return () => listeners.delete(listener);
        },
        emit(...args: T) {
            for (const listener of [...listeners]) {
                listener(...args);
            }
        },
        count: () : number => listeners.size,
    };
}

async function* once(chunk: Uint8Array) : AsyncGenerator<Uint8Array> {
    yield chunk;
}

/** In-process bridge: memory storage and vault, echo TCP/WebSocket, injectable HTTP. */
export function createMockBridge(options: MockBridgeOptions = {}) : Bridge & {
    /** Test hook: simulate the shell moving the app to the foreground or background. */
    simulateLifecycle(state: 'foreground' | 'background') : void;
    /** Test hook: a sensor's reading, passed to whoever watches that sensor. */
    simulateSensor(reading: SensorReading) : void;
    /** Test hook: the brightness last set; undefined until set, null when given back. */
    brightness() : number | null | undefined;
    /** Test hook: how many listen to a sensor. */
    watching(sensor: DeviceSensor) : number;
    /** Test hook: how often the page said it started, and asked for the pending update. */
    appCalls() : { ready: number; applied: number };
} {
    const files = new Map<string, Uint8Array>();
    const secrets = new Map<string, { value: string; allowedHosts: string[] }>();
    const foreground = emitter<[]>();
    const background = emitter<[]>();
    const sensors: Record<DeviceSensor, ReturnType<typeof emitter<[SensorReading]>>> = { proximity: emitter(), light: emitter() };
    let brightness: number | null | undefined;
    let updateStatus = options.updates;
    let readyCalls = 0;
    let appliedUpdates = 0;
    const updates = () : AppUpdateStatus => {
        if (!updateStatus) {
            throw new Error('updates are not available in this host');
        }

        return updateStatus;
    };

    function echoChannel<M>() : {
        send(message: M) : Promise<void>;
        close() : Promise<void>;
        onMessage(listener: (message: M) => void) : Unsubscribe;
        onClose(listener: (reason?: string) => void) : Unsubscribe;
    } {
        const messages = emitter<[M]>();
        const closed = emitter<[string | undefined]>();
        let open = true;

        return {
            async send(message) {
                if (!open) {
                    throw new Error('channel closed');
                }

                queueMicrotask(() => messages.emit(message));
            },
            async close() {
                if (!open) {
                    return;
                }

                open = false;
                closed.emit(undefined);
            },
            onMessage: messages.on,
            onClose: (listener) => closed.on(listener),
        };
    }

    return {
        net: {
            async browse(type) {
                return options.services?.[type] ?? [];
            },
            http: {
                async request(request) : Promise<HttpResponse> {
                    if (!options.http) {
                        throw new Error('mock bridge: no http handler configured');
                    }

                    const response = await options.http(request);

                    return {
                        status: response.status,
                        headers: response.headers ?? {},
                        body: once(response.body ?? new Uint8Array()),
                    };
                },
            },
            ws: {
                async open() : Promise<WsChannel> {
                    return { protocol: '', ...echoChannel<WsMessage>() };
                },
            },
            tcp: {
                async open() : Promise<TcpChannel> {
                    const channel = echoChannel<Uint8Array>();

                    return { send: channel.send, close: channel.close, onData: channel.onMessage, onClose: channel.onClose };
                },
            },
        },
        vault: {
            async set(id, value, { allowedHosts }) {
                secrets.set(id, { value, allowedHosts: [...allowedHosts] });
            },
            async has(id) {
                return secrets.has(id);
            },
            async delete(id) {
                secrets.delete(id);
            },
        },
        storage: {
            async read(path) {
                return files.get(path) ?? null;
            },
            async write(path, data) {
                files.set(path, data.slice());
            },
            async list(prefix) {
                return [...files.keys()].filter((key) => key.startsWith(prefix)).sort();
            },
            async remove(path) {
                files.delete(path);
            },
        },
        device: {
            async keepAwake() {},
            async setBrightness(level) {
                if (!options.device?.brightness) {
                    throw new Error('this device cannot set its brightness');
                }
                brightness = level;
            },
            async fullscreen() {},
            async info() {
                return { platform: 'mock', osVersion: '0', model: 'mock', ...options.device };
            },
            async watchSensor(sensor, listener) {
                if (!options.device?.sensors?.includes(sensor)) {
                    throw new Error(`this device has no ${sensor} sensor`);
                }

                return sensors[sensor].on(listener);
            },
        },
        app: {
            async updateStatus() {
                return updates();
            },
            async checkForUpdates() {
                return updates();
            },
            async applyUpdate() {
                const status = updates();
                if (!status.pending) {
                    throw new Error('no update is ready');
                }
                appliedUpdates++;
            },
            async ready() {
                updates();
                readyCalls++;
            },
            async setChannel(channel) {
                updateStatus = { ...updates(), channel };

                return updateStatus;
            },
        },
        lifecycle: {
            onForeground: foreground.on,
            onBackground: background.on,
        },
        brightness: () => brightness,
        watching: (sensor) => sensors[sensor].count(),
        appCalls: () => ({ ready: readyCalls, applied: appliedUpdates }),
        simulateSensor(reading) {
            sensors[reading.sensor].emit(reading);
        },
        simulateLifecycle(state) {
            (state === 'foreground' ? foreground : background).emit();
        },
    };
}

import type { DataSource, Driver, Host, HostFetchInit, HostResponse, HostStream, HostTcpSocket, HostWebSocket, HostWsOptions, Reading } from './driver.ts';
import type { DriverManifest } from './manifest.ts';
import { createPermissionGate, type PermissionGate } from './permission_gate.ts';

/**
 * The test harness for drivers (`@tilez/driver-sdk/testing`): a `Host` that answers from recorded
 * responses and records what the driver did. With a manifest, every connection goes through the
 * permission gate, as in the app, so a driver that reaches an undeclared host fails its tests.
 */

declare const TextEncoder: new () => { encode(text: string) : Uint8Array };
declare const TextDecoder: new () => { decode(bytes: Uint8Array) : string };
declare const setTimeout: (callback: () => void, ms: number) => unknown;

export interface RecordedResponse {
    status?: number;
    headers?: Record<string, string>;
    body: string | Uint8Array;
}

export type HttpAnswers =
    | Readonly<Record<string, RecordedResponse>>
    | ((url: string, init: HostFetchInit) => RecordedResponse | Promise<RecordedResponse>);

export interface TestHostOptions {
    /** With a manifest, `fetch`, `ws` and `tcp` are checked against its permissions and `config`. */
    manifest?: DriverManifest;
    config?: Readonly<Record<string, unknown>>;
    /** Answers by URL prefix (the longest one that matches), or a function. No answer: the fetch rejects. */
    http?: HttpAnswers;
    ws?: (url: string, options: HostWsOptions) => HostWebSocket | Promise<HostWebSocket>;
    /** Answers `host.stream`; recorded in `requests` as a fetch is. No peer: the stream rejects. */
    stream?: (url: string, init: HostFetchInit) => HostStream | Promise<HostStream>;
    tcp?: (host: string, port: number) => HostTcpSocket | Promise<HostTcpSocket>;
    /** `host.sleep` waits for real unless this is set; `true` resolves at once. */
    instantSleep?: boolean;
}

export interface FetchCall {
    url: string;
    init: HostFetchInit;
}

export interface TestHost {
    readonly host: Host;
    readonly requests: FetchCall[];
    /** Source ids, in the order the driver notified them. */
    readonly notified: string[];
    readonly failures: { sourceId: string; reason: string }[];
    readonly logs: string[];
    /** Connections the gate refused, as `fetch <url>: <reason>`. */
    readonly denied: string[];
    readonly storage: Map<string, string>;
}

export function recordedResponse(answer: RecordedResponse) : HostResponse {
    const bytes = typeof answer.body === 'string' ? new TextEncoder().encode(answer.body) : answer.body;
    const status = answer.status ?? 200;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(answer.headers ?? {})) {
        headers[name.toLowerCase()] = value;
    }
    const text = async () : Promise<string> => new TextDecoder().decode(bytes);

    return {
        ok: status >= 200 && status < 300,
        status,
        headers,
        text,
        json: async () => JSON.parse(await text()) as unknown,
        bytes: async () => bytes.slice(),
    };
}

function answerFor(answers: HttpAnswers | undefined, url: string, init: HostFetchInit) : RecordedResponse | Promise<RecordedResponse> {
    if (typeof answers === 'function') {
        return answers(url, init);
    }

    const prefix = Object.keys(answers ?? {})
        .filter((candidate) => url.startsWith(candidate))
        .sort((a, b) => b.length - a.length)[0];
    if (prefix === undefined || !answers) {
        throw new Error(`no recorded answer for ${url}`);
    }

    return answers[prefix]!;
}

export function createTestHost(options: TestHostOptions = {}) : TestHost {
    const gate: PermissionGate | undefined = options.manifest ? createPermissionGate(options.manifest.permissions, options.config ?? {}) : undefined;
    const requests: FetchCall[] = [];
    const notified: string[] = [];
    const failures: { sourceId: string; reason: string }[] = [];
    const logs: string[] = [];
    const denied: string[] = [];
    const storage = new Map<string, string>();

    const refuse = (what: string, reason: string) : never => {
        denied.push(`${what}: ${reason}`);
        throw new Error(reason);
    };

    const host: Host = {
        async fetch(url, init = {}) {
            const checked = gate ? gate.checkHttp(url) : { ok: true as const, value: url };
            if (!checked.ok) {
                return refuse(`fetch ${url}`, checked.reason);
            }

            requests.push({ url: checked.value, init });

            return recordedResponse(await answerFor(options.http, checked.value, init));
        },
        async stream(url, init = {}) {
            const checked = gate ? gate.checkHttp(url) : { ok: true as const, value: url };
            if (!checked.ok) {
                return refuse(`stream ${url}`, checked.reason);
            }
            if (!options.stream) {
                throw new Error(`no stream peer for ${url} in this test`);
            }

            requests.push({ url: checked.value, init });

            return options.stream(checked.value, init);
        },
        async ws(url, wsOptions = {}) {
            const checked = gate ? gate.checkWs(url) : { ok: true as const, value: url };
            if (!checked.ok) {
                return refuse(`ws ${url}`, checked.reason);
            }
            if (!options.ws) {
                throw new Error(`no WebSocket peer for ${url} in this test`);
            }

            return options.ws(checked.value, wsOptions);
        },
        async tcp(hostName, port) {
            const checked = gate ? gate.checkTcp(hostName, port) : { ok: true as const, value: hostName };
            if (!checked.ok) {
                return refuse(`tcp ${hostName}:${port}`, checked.reason);
            }
            if (!options.tcp) {
                throw new Error(`no TCP peer for ${hostName}:${port} in this test`);
            }

            return options.tcp(checked.value, port);
        },
        storage: {
            get: async (key) => storage.get(key),
            set: async (key, value) => {
                storage.set(key, value);
            },
            remove: async (key) => {
                storage.delete(key);
            },
        },
        notify: (source) => notified.push(source.id),
        fail: (source, reason) => failures.push({ sourceId: source.id, reason }),
        log: (message) => logs.push(message),
        sleep: (ms) => (options.instantSleep ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))),
    };

    return { host, requests, notified, failures, logs, denied, storage };
}

export interface RunOptions {
    config: Readonly<Record<string, unknown>>;
    sources: readonly DataSource[];
    /** The sources the refresh is for; default all. */
    due?: readonly DataSource[];
}

/**
 * Starts the driver as the app does (init, register every source), refreshes once, and reads every
 * source that was notified. Returns the readings by source id.
 */
export async function runDriver(driver: Driver, host: Host, options: RunOptions) : Promise<Map<string, Reading[] | null>> {
    const notified = new Set<string>();
    const tracking: Host = {
        ...host,
        notify(source) {
            notified.add(source.id);
            host.notify(source);
        },
    };

    await driver.init(options.config, tracking);
    for (const source of options.sources) {
        driver.register(source);
    }
    await driver.refresh?.(options.due ?? options.sources);

    const readings = new Map<string, Reading[] | null>();
    for (const source of options.sources) {
        if (notified.has(source.id)) {
            readings.set(source.id, await driver.read(source));
        }
    }

    return readings;
}

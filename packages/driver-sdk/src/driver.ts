/**
 * The driver contract (proposal §6.3), carried forward from the legacy JavaScript drivers:
 * `registerSource` became `register`, `getData` became `read`, `notifySink` became `host.notify`.
 *
 * A driver runs in a Worker without network access of its own. Everything it does outside the
 * Worker goes through `Host`, and every connection is checked against its manifest's permissions
 * (`manifest.ts`, `permission_gate.ts`). No DOM types here: drivers must stay portable.
 */

import type { FormPath } from './forms.ts';
import type { Choice, SourceDescription, SourceOptions, TestResult } from './metadata.ts';

/**
 * A data source as the dashboard defines it, with the driver-specific options next to `id`
 * (for example `attribute`, `query`, `refreshInterval`). `id` is unique per driver instance.
 */
export interface DataSource {
    readonly id: string;
    readonly [option: string]: unknown;
}

/** One value a driver reports. A time series is a list of readings with `time`. */
export interface Reading {
    readonly tags?: Readonly<Record<string, string>>;
    readonly value: unknown;
    /** Milliseconds since the Unix epoch. */
    readonly time?: number;
}

export interface HostFetchInit {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    /** The whole exchange, body included. Default: the bridge's default (30 s). */
    timeoutMs?: number;
    /**
     * `manual`: a redirect is the response, with its `location` header, instead of being followed; for a
     * login whose code comes in a redirect to an app's own scheme. Default: `follow`.
     */
    redirect?: 'follow' | 'manual';
    /** `https:` only: whom to trust instead of the system's authorities, for a device's own certificate (a Hue bridge's). */
    tls?: HostTls;
}

/**
 * Trust for one `https:` request (hue-driver HU-9): the chain is checked against `ca` only, and the
 * certificate's name (a DNS name in its subject alternative names, or its CN when it has none, in
 * any case) against `serverName`, or the URL's host when absent. A host that cannot refuses the request.
 */
export interface HostTls {
    /** PEM certificates of the authorities to trust; at least one. */
    ca: string[];
    /** The name the certificate must carry, for a device reached by its address but named by its id. */
    serverName?: string;
    /** Any name, as long as one of `ca` signed the certificate; for learning a device's name once. */
    anyName?: boolean;
}

/** A subset of the Fetch `Response`, with the semantics of the real one (unlike the legacy shim). */
export interface HostResponse {
    readonly ok: boolean;
    readonly status: number;
    /** Lower-case header names. */
    readonly headers: Readonly<Record<string, string>>;
    text() : Promise<string>;
    json() : Promise<unknown>;
    bytes() : Promise<Uint8Array>;
}

/**
 * A response whose body arrives as it comes (`Host.stream`): an event stream, which does not end
 * (hue-driver HU-11a). Listeners added right after the answer see every piece.
 */
export interface HostStream {
    readonly status: number;
    /** Lower-case header names. */
    readonly headers: Readonly<Record<string, string>>;
    /** A piece of the body, as it arrived; pieces do not follow the body's lines or events. */
    onData(listener: (data: Uint8Array) => void) : () => void;
    /** The body ended: `reason` is absent when it is complete, and says why when it was cut off. */
    onClose(listener: (reason?: string) => void) : () => void;
    /** Stops the request; `onClose` follows, without a reason, as for a WebSocket. */
    close() : Promise<void>;
}

export type HostWsMessage = string | Uint8Array;

/** A WebSocket opened by the host. Listeners added right after the open see every message. */
export interface HostWebSocket {
    /** The subprotocol the server chose; '' when none. */
    readonly protocol: string;
    send(message: HostWsMessage) : Promise<void>;
    close() : Promise<void>;
    onMessage(listener: (message: HostWsMessage) => void) : () => void;
    onClose(listener: (reason?: string) => void) : () => void;
}

/** A raw TCP connection opened by the host. */
export interface HostTcpSocket {
    send(data: Uint8Array) : Promise<void>;
    close() : Promise<void>;
    onData(listener: (data: Uint8Array) => void) : () => void;
    onClose(listener: (reason?: string) => void) : () => void;
}

/**
 * Small values kept for this driver instance across restarts (a token it was given, a device id).
 * Keys: letters, digits, `.`, `_` and `-`, at most 128; values at most 1 MB.
 */
export interface HostStorage {
    get(key: string) : Promise<string | undefined>;
    set(key: string, value: string) : Promise<void>;
    remove(key: string) : Promise<void>;
}

export interface HostWsOptions {
    headers?: Record<string, string>;
    protocols?: string[];
}

/**
 * What a driver can do outside its Worker. `fetch`, `ws` and `tcp` reach only the hosts the
 * driver's manifest and configuration allow; anything else is refused with an Error that says so.
 */
export interface Host {
    /** HTTP through the native bridge: no CORS, cleartext allowed. Rejects on network failure and refusal only. */
    fetch(url: string, init?: HostFetchInit) : Promise<HostResponse>;
    /**
     * As `fetch`, but answers once the head has arrived, and gives the body as it comes. `timeoutMs`
     * still covers the whole exchange (at most 10 minutes): a stream that does not end is opened again.
     * Allowed as `fetch` is; an open stream counts as one of the driver's connections.
     */
    stream(url: string, init?: HostFetchInit) : Promise<HostStream>;
    /** Needs `"ws": true` in the manifest's permissions. */
    ws(url: string, options?: HostWsOptions) : Promise<HostWebSocket>;
    /** Needs `"tcp": true` in the manifest's permissions. */
    tcp(host: string, port: number) : Promise<HostTcpSocket>;
    readonly storage: HostStorage;
    /** Tells the host that new readings are available for `source`; the host then calls `read`. */
    notify(source: DataSource) : void;
    /** Tells the host that getting `source`'s readings failed, and why; the host backs off and shows it. */
    fail(source: DataSource, reason: string) : void;
    log(message: string) : void;
    sleep(ms: number) : Promise<void>;
}

/** A request a device made to a receiving driver's address on the hub (data-logging.md DL-13). */
export interface PushRequest {
    method: 'GET' | 'POST' | 'PUT';
    /** The query, without its "?". */
    query: string;
    contentType?: string;
    body?: string;
}

/** What a receiving driver made of a push. */
export interface PushAnswer {
    /** The HTTP status the device gets: 200 when it was taken. */
    status: number;
    /** Why it was not taken. */
    error?: string;
    /** What came, field by field, as text, without what identifies or signs the device: shown to the hub's admin. */
    fields?: Record<string, string>;
    /** The values it gave, by the source option that picks each (its `attribute`). */
    values?: Record<string, number>;
}

export interface Driver {
    /** `config` is the driver's entry in the dashboard, credentials included (the vault is deferred, decision §12). */
    init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void>;
    register(source: DataSource) : void;
    /**
     * Gets fresh readings for the sources that are due, chosen by the host's scheduler (proposal
     * §6.8), and reports each with `host.notify` or `host.fail`. A driver may notify other sources
     * too, when one request answers for several. Never called while the previous call runs.
     */
    refresh?(due: readonly DataSource[]) : Promise<void>;
    read(source: DataSource) : Promise<Reading[] | null>;
    command?(name: string, arg?: unknown, source?: DataSource) : Promise<boolean>;
    /**
     * The devices this driver can offer (the legacy `GetAllDevices`). `id` is what a data source
     * names as its `device`. Kept for drivers written before `choices`, which the host asks first;
     * the host answers `choices('device', {})` from this when a driver has no `choices`.
     */
    listDevices?() : Promise<DriverDevice[]>;
    /**
     * The values `parameter` of a source can take, given the parameters chosen so far (M-2): the
     * hub's devices, then a device's attributes. May ask the system, so it may take time and fail.
     * The parameters are the manifest's `sourceSchema`; those with `"x-choices": true` are asked.
     * In a form of more than one level (spec §5.6), `chosen` is the whole value so far, nested, and
     * `path` says where the field is (`["where", 0, "tag"]`); `parameter` is its last name.
     */
    choices?(parameter: string, chosen: SourceOptions, path?: FormPath) : Promise<Choice[]>;
    /**
     * The JSON Schema of a sub-form marked `"x-form": "driver"` in the `sourceSchema`, at `path`,
     * from what was chosen so far (F-5): what only the system knows, such as a device's own
     * settings. The same form language as the `sourceSchema` (`forms.ts`).
     */
    describeForm?(path: FormPath, chosen: SourceOptions) : Promise<Record<string, unknown>>;
    /** What a source with these options gives, and the commands it takes (M-3). */
    describeSource?(options: SourceOptions) : Promise<SourceDescription>;
    /**
     * Connects with the configuration the driver was started with and reads once (M-7). The host
     * starts a driver of its own for it, with no sources, and stops it after.
     */
    test?() : Promise<TestResult>;
    dispose() : Promise<void>;
    /**
     * A device's push, for a driver whose manifest `receives` (data-logging.md DL-13): the hub has
     * checked where it came from and its secret. Its sources' readings follow from it.
     */
    receive?(request: PushRequest) : Promise<PushAnswer>;
}

export interface DriverDevice {
    readonly id: string;
    readonly name: string;
    /** What the device is, in the driver's words (for example `Virtual Switch`). */
    readonly kind?: string;
    /** Where it is, if the system knows (for example a room). */
    readonly place?: string;
}

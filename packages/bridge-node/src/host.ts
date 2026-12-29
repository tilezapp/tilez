import { Buffer } from 'node:buffer';
import dns from 'node:dns';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { Agent, WebSocket, buildConnector, fetch, type Dispatcher } from 'undici';
import {
    FrameType,
    HOST_EVENT_CHANNEL,
    MAX_BROWSE_MS,
    SERVICE_TYPE_PATTERN,
    WsMessageKind,
    decodeFrame,
    encodeFrame,
    isValidStoragePath,
    isValidStoragePrefix,
    redactCredentials,
    type AppUpdateStatus,
    type BridgeRequest,
    type BridgeResults,
    type BrowsedService,
    type HostEvent,
    type HttpOpenRequest,
    type HttpTls,
    type HttpResponseHead,
    type OpenRequest,
    type TcpOpenRequest,
    type UpdateChannel,
    type WsOpenRequest,
} from '@tilez/bridge';
import { browseMdns } from './mdns.ts';

// The Node side of native bridge v1, written once for every Node host: the Electron shell now, the
// companion server (decision §11). It knows nothing about how frames travel; the host passes
// incoming frames to `receive` and gets outgoing ones through `send`. Frame layout and channel
// conversation are specified in packages/bridge/src/protocol.ts.
// State: `net.tcp`, `net.http`, `net.ws` channels; `storage`, `device.info`, `device.keepAwake` and
// `net.browse` requests; `lifecycle`
// events. Everything it logs or reports is passed through `redactCredentials` (decision §12).

export interface NodeBridgeHostOptions {
    /** Receives denied and malformed frames. Default: console.warn. */
    log?: (message: string) => void;
    /** The directory `storage` works in; created when first written. Without it, `storage` is refused. */
    storageRoot?: string;
    /** What `device.info` answers. Default: the operating system's. */
    deviceInfo?: () => BridgeResults['device.info'];
    /**
     * Keeps the screen on, or lets it turn off (`device.keepAwake`): the Electron shell's
     * `powerSaveBlocker`. Without it the request is refused: the Tilez Hub has no screen, and a
     * browser keeps itself awake in the page.
     */
    keepAwake?: (enabled: boolean) => void;
    /** Looks for a service type on the LAN (`net.browse`). Default: mDNS on every LAN adapter (`mdns.ts`). */
    browse?: (type: string, timeoutMs: number) => Promise<BrowsedService[]>;
    /**
     * Which addresses `net.*` may connect to, checked on the address a name resolves to (so a name
     * cannot be re-pointed after the check) and on every redirect. Default: every address.
     */
    allowAddress?: (address: string) => boolean;
    /**
     * The shell's updates of the app (`app.*`, app-updates AU-27): the Electron shell's updater
     * (updates/). Without it every `app.*` request is refused: the Tilez Hub serves the bundle
     * it was deployed with.
     */
    updates?: AppUpdates;
}

/** What a shell's updater answers the page (app-updates AU-27). */
export interface AppUpdates {
    status() : AppUpdateStatus;
    check() : Promise<AppUpdateStatus>;
    /** Loads the pending release; the page is replaced. */
    apply() : Promise<void>;
    ready() : void;
    setChannel(channel: UpdateChannel) : AppUpdateStatus;
}

export interface NodeBridgeHost {
    /** One encoded frame from the app. Malformed frames are logged and dropped, never answered. */
    receive(frame: Uint8Array) : void;
    /** Tells the app it went to the foreground or the background. */
    lifecycle(state: HostEvent['state']) : void;
    /** Closes every channel, for a page that reloads or goes away. Nothing is sent to the app. */
    closeAll() : void;
}

const MAX_CHANNELS = 64;
const CONNECT_TIMEOUT_MS = 10_000;
const MAX_HTTP_TIMEOUT_MS = 10 * 60_000;
const MAX_CA_COUNT = 8;
const MAX_CA_LENGTH = 16 * 1024;
/** Dispatchers kept for requests with their own trust, so that a device's connection is reused. */
const MAX_TLS_DISPATCHERS = 16;
const WRITTEN = Buffer.from('{"type":"written"}');
const EMPTY = new Uint8Array();
/** Numbers the temporary files of `storage.write`, so that two writes at the same moment use two. */
let writeCount = 0;

interface Channel {
    /** Data from the app. */
    write(payload: Uint8Array) : void;
    /** The app asked to close. */
    close() : void;
    /** The page is gone: stop without reporting. */
    destroy() : void;
}

/** Whether `url` is an address with one of these schemes, as the URL standard parses it (as browsers do). */
function hasScheme(url: unknown, schemes: readonly string[]) : url is string {
    return typeof url === 'string' && URL.canParse(url) && schemes.includes(new URL(url).protocol);
}

/** An http request's `tls` (hue-driver HU-9), or what is wrong with it. */
function parseTls(value: unknown, url: string) : HttpTls | string {
    if (new URL(url).protocol !== 'https:') {
        return 'http: tls is for https: only';
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return 'http: tls is not an object';
    }

    const { ca, serverName, anyName } = value as Record<string, unknown>;
    const isCertificate = (pem: unknown) : pem is string => typeof pem === 'string' && pem.length <= MAX_CA_LENGTH && pem.includes('-----BEGIN CERTIFICATE-----');
    if (!Array.isArray(ca) || ca.length === 0 || ca.length > MAX_CA_COUNT || !ca.every(isCertificate)) {
        return `http: tls.ca is not 1 to ${MAX_CA_COUNT} PEM certificates`;
    }
    if (serverName !== undefined && (typeof serverName !== 'string' || !/^[A-Za-z0-9.-]{1,253}$/.test(serverName))) {
        return 'http: tls.serverName is not a host name';
    }
    if (anyName !== undefined && typeof anyName !== 'boolean') {
        return 'http: tls.anyName is not true or false';
    }
    if (anyName && serverName !== undefined) {
        return 'http: tls has both serverName and anyName';
    }

    return { ca, ...(serverName !== undefined ? { serverName } : {}), ...(anyName ? { anyName } : {}) };
}

/** The open request, or what is wrong with it (never its values, which may hold credentials). */
function parseOpen(payload: Uint8Array) : OpenRequest | string {
    let request: Record<string, unknown>;
    try {
        request = JSON.parse(Buffer.from(payload).toString('utf8')) as Record<string, unknown>;
    } catch {
        return 'not JSON';
    }

    if (request.kind === 'tcp') {
        const { host, port } = request;
        if (typeof host !== 'string' || host.length === 0 || host.length > 255) {
            return 'tcp: the host is missing or too long';
        }
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) {
            return 'tcp: the port is not 1 to 65535';
        }

        return { kind: 'tcp', host, port };
    }

    if (request.kind === 'http') {
        const { method, url, headers, body, timeoutMs, redirect } = request;
        if (typeof method !== 'string' || !/^[A-Za-z]{1,16}$/.test(method)) {
            return 'http: the method is not a word of letters';
        }
        if (!hasScheme(url, ['http:', 'https:'])) {
            return 'http: the url is not an http:// or https:// address';
        }
        if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
            return 'http: the headers are not an object';
        }
        if (!Object.values(headers).every((value) => typeof value === 'string')) {
            return 'http: a header value is not text';
        }
        if (body !== undefined && typeof body !== 'string') {
            return 'http: the body is not base64 text';
        }
        if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_HTTP_TIMEOUT_MS) {
            return 'http: timeoutMs is not 1 to 600000';
        }
        if (redirect !== undefined && redirect !== 'manual') {
            return 'http: redirect is not "manual"';
        }
        const tls = request.tls === undefined ? undefined : parseTls(request.tls, url);
        if (typeof tls === 'string') {
            return tls;
        }

        return {
            kind: 'http',
            method: method.toUpperCase(),
            url,
            headers: headers as Record<string, string>,
            ...(body !== undefined ? { body } : {}),
            timeoutMs,
            ...(redirect !== undefined ? { redirect } : {}),
            ...(tls !== undefined ? { tls } : {}),
        };
    }

    if (request.kind === 'ws') {
        const { url, headers, protocols } = request;
        if (!hasScheme(url, ['ws:', 'wss:'])) {
            return 'ws: the url is not a ws:// or wss:// address';
        }
        if (typeof headers !== 'object' || headers === null || Array.isArray(headers) || !Object.values(headers).every((value) => typeof value === 'string')) {
            return 'ws: the headers are not an object of text values';
        }
        if (!Array.isArray(protocols) || !protocols.every((protocol) => typeof protocol === 'string' && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(protocol))) {
            return 'ws: a subprotocol is not a token';
        }

        return { kind: 'ws', url, headers: headers as Record<string, string>, protocols: protocols as string[] };
    }

    return 'unknown kind';
}

function parseRequest(payload: Uint8Array) : BridgeRequest | null {
    let request: Record<string, unknown>;
    try {
        request = JSON.parse(Buffer.from(payload).toString('utf8')) as Record<string, unknown>;
    } catch {
        return null;
    }

    const { op } = request;
    const isPath = (value: unknown) : value is string => typeof value === 'string' && isValidStoragePath(value);
    switch (op) {
        case 'storage.read':
        case 'storage.remove':
            return isPath(request.path) ? { op, path: request.path } : null;
        case 'storage.write':
            return isPath(request.path) && typeof request.data === 'string' ? { op, path: request.path, data: request.data } : null;
        case 'storage.list':
            return typeof request.prefix === 'string' && isValidStoragePrefix(request.prefix) ? { op, prefix: request.prefix } : null;
        case 'device.info':
            return { op };
        case 'device.keepAwake':
            return typeof request.enabled === 'boolean' ? { op, enabled: request.enabled } : null;
        case 'net.browse':
            return typeof request.type === 'string' && SERVICE_TYPE_PATTERN.test(request.type) && typeof request.timeoutMs === 'number' && request.timeoutMs > 0 && request.timeoutMs <= MAX_BROWSE_MS
                ? { op, type: request.type, timeoutMs: request.timeoutMs }
                : null;
        case 'app.updateStatus':
        case 'app.checkForUpdates':
        case 'app.applyUpdate':
        case 'app.ready':
            return { op };
        case 'app.setChannel':
            return request.channel === 'test' || request.channel === 'stable' ? { op, channel: request.channel } : null;
        default:
            return null;
    }
}

/** Windows refuses a rename onto a file another rename is replacing at that moment; tried again shortly. */
const RENAME_RETRIES = 5;

async function renameOver(from: string, to: string) : Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            await rename(from, to);

            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (attempt >= RENAME_RETRIES || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
                throw error;
            }

            await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
        }
    }
}

function defaultDeviceInfo() : BridgeResults['device.info'] {
    return { platform: process.platform, osVersion: os.release(), model: `${os.type()} ${os.machine()}` };
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** How `net.*` reaches the network when only some addresses are allowed: a DNS lookup and a connector that refuse the others. */
interface GuardedNetwork {
    /** For `net.connect`: resolves a name to its allowed addresses only. */
    lookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback) : void;
    /** Throws when `host` is an address literal that is not allowed; names are checked by `lookup`. */
    checkLiteral(host: string) : void;
    /** For fetch and WebSocket: every connection, redirects included, goes through `lookup` and `checkLiteral`. */
    dispatcher: Dispatcher;
}

function guardNetwork(allowAddress: (address: string) => boolean) : GuardedNetwork {
    const checkLiteral = (host: string) : void => {
        const address = host.replace(/^\[(.*)\]$/, '$1');
        if (net.isIP(address) !== 0 && !allowAddress(address)) {
            throw new Error(`address not allowed: ${address}`);
        }
    };
    const lookup = (hostname: string, options: dns.LookupOptions, callback: LookupCallback) : void => {
        dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
            if (error) {
                return callback(error, '');
            }

            const allowed = addresses.filter((entry) => allowAddress(entry.address));
            const first = allowed[0];
            if (!first) {
                return callback(new Error(`address not allowed: ${hostname} (${addresses.map((entry) => entry.address).join(', ')})`), '');
            }

            return options.all ? callback(null, allowed) : callback(null, first.address, first.family);
        });
    };
    // undici passes the connector's options on to net.connect and tls.connect, `lookup` included.
    const connector = buildConnector({ lookup } as buildConnector.BuildOptions);
    const dispatcher = new Agent({
        connect(options, callback) {
            try {
                checkLiteral(options.hostname);
            } catch (error) {
                return callback(error as Error, null);
            }

            return connector(options, callback);
        },
    });

    return { lookup, checkLiteral, dispatcher };
}

/**
 * For a request with its own trust (HU-9): connections that check the chain against `tls.ca` only and
 * the certificate's name against `tls.serverName` (Node's check: a DNS name in the subject alternative
 * names, or the CN when there are none), through the guard when there is one.
 */
function tlsDispatcher(tls: HttpTls, guarded: GuardedNetwork | undefined) : Dispatcher {
    const connector = buildConnector({
        ...(guarded ? { lookup: guarded.lookup } : {}),
        ca: tls.ca,
        checkServerIdentity: (host: string, certificate: PeerCertificate) => (tls.anyName ? undefined : checkServerIdentity(tls.serverName ?? host, certificate)),
    } as buildConnector.BuildOptions);

    return new Agent({
        connect(options, callback) {
            try {
                guarded?.checkLiteral(options.hostname);
            } catch (error) {
                return callback(error as Error, null);
            }

            return connector(options, callback);
        },
    });
}

const isMissing = (error: unknown) : boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** The message of a failed fetch, with the network error undici keeps in `cause`. */
function describeError(error: unknown) : string {
    if (!(error instanceof Error)) {
        return String(error);
    }

    const cause = error.cause instanceof Error ? error.cause.message : undefined;

    return cause && cause !== error.message ? `${error.message}: ${cause}` : error.message;
}

export function createNodeBridgeHost(send: (frame: Uint8Array) => void, options: NodeBridgeHostOptions = {}) : NodeBridgeHost {
    const sink = options.log ?? ((message: string) => console.warn(message));
    const log = (message: string) : void => sink(redactCredentials(message));
    const channels = new Map<number, Channel>();
    const guarded = options.allowAddress ? guardNetwork(options.allowAddress) : undefined;
    const tlsDispatchers = new Map<string, Dispatcher>();

    /** The dispatcher for a request: its own trust's, the guard's, or undici's default. */
    function dispatcherFor(request: HttpOpenRequest) : Dispatcher | undefined {
        if (!request.tls) {
            return guarded?.dispatcher;
        }

        const key = JSON.stringify(request.tls);
        let dispatcher = tlsDispatchers.get(key);
        if (dispatcher) {
            // Most recently used last, so that the oldest goes first.
            tlsDispatchers.delete(key);
        } else {
            dispatcher = tlsDispatcher(request.tls, guarded);
            const oldest = tlsDispatchers.size >= MAX_TLS_DISPATCHERS ? tlsDispatchers.keys().next().value : undefined;
            if (oldest !== undefined) {
                void tlsDispatchers.get(oldest)?.close();
                tlsDispatchers.delete(oldest);
            }
        }
        tlsDispatchers.set(key, dispatcher);

        return dispatcher;
    }

    function post(type: FrameType, channelId: number, payload: Uint8Array = EMPTY) : void {
        send(encodeFrame({ type, channelId, payload }));
    }

    function postJson(type: FrameType, channelId: number, value: unknown) : void {
        post(type, channelId, Buffer.from(JSON.stringify(value)));
    }

    function fail(channelId: number, message: string) : void {
        postJson(FrameType.Error, channelId, { message: redactCredentials(message) });
    }

    function storagePath(relative: string) : string {
        if (!options.storageRoot) {
            throw new Error('storage is not available in this host');
        }

        return path.join(options.storageRoot, ...relative.split('/'));
    }

    /** Removes this folder and the ones above it while they are empty, up to the storage root. */
    async function removeEmptyFolders(folder: string) : Promise<void> {
        const root = path.resolve(options.storageRoot!);
        for (let current = path.resolve(folder); current !== root && current.startsWith(root + path.sep); current = path.dirname(current)) {
            try {
                await rmdir(current);
            } catch {
                // Not empty (or gone already): the folders above it are not empty either.
                return;
            }
        }
    }

    async function listFiles(prefix: string) : Promise<string[]> {
        if (!options.storageRoot) {
            throw new Error('storage is not available in this host');
        }

        let entries;
        try {
            entries = await readdir(options.storageRoot, { recursive: true, withFileTypes: true });
        } catch (error) {
            if (isMissing(error)) {
                return [];
            }
            throw error;
        }

        return entries
            .filter((entry) => entry.isFile())
            .map((entry) => path.relative(options.storageRoot!, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
            .filter((relative) => isValidStoragePath(relative) && relative.startsWith(prefix))
            .sort();
    }

    async function answer(request: BridgeRequest) : Promise<unknown> {
        switch (request.op) {
            case 'storage.read':
                try {
                    return { data: (await readFile(storagePath(request.path))).toString('base64') };
                } catch (error) {
                    if (isMissing(error)) {
                        return { data: null };
                    }
                    throw error;
                }
            case 'storage.write': {
                const file = storagePath(request.path);
                await mkdir(path.dirname(file), { recursive: true });
                // Written beside the file and renamed over it, so a reader never sees half a file.
                // The temporary name is not a valid storage path, so `list` never shows it.
                const temporary = `${file}~${process.pid}-${++writeCount}`;
                try {
                    await writeFile(temporary, Buffer.from(request.data, 'base64'));
                } catch (error) {
                    if (!isMissing(error)) {
                        throw error;
                    }
                    // A remove took the folder away, empty, between the two steps: make it again.
                    await mkdir(path.dirname(file), { recursive: true });
                    await writeFile(temporary, Buffer.from(request.data, 'base64'));
                }
                await renameOver(temporary, file);

                return {};
            }
            case 'storage.list':
                return { paths: await listFiles(request.prefix) };
            case 'storage.remove':
                await rm(storagePath(request.path), { force: true });
                await removeEmptyFolders(path.dirname(storagePath(request.path)));

                return {};
            case 'device.info':
                return (options.deviceInfo ?? defaultDeviceInfo)();
            case 'device.keepAwake':
                if (!options.keepAwake) {
                    throw new Error('keeping the screen on is not available in this host');
                }

                options.keepAwake(request.enabled);

                return {};
            case 'net.browse':
                return { services: await (options.browse ?? ((type, timeoutMs) => browseMdns(type, timeoutMs, log)))(request.type, request.timeoutMs) };
            case 'app.updateStatus':
                return updates().status();
            case 'app.checkForUpdates':
                return updates().check();
            case 'app.applyUpdate':
                await updates().apply();

                return {};
            case 'app.ready':
                updates().ready();

                return {};
            case 'app.setChannel':
                return updates().setChannel(request.channel);
        }
    }

    function updates() : AppUpdates {
        if (!options.updates) {
            throw new Error('updates are not available in this host');
        }

        return options.updates;
    }

    function handleRequest(id: number, payload: Uint8Array) : void {
        const request = parseRequest(payload);
        if (!request) {
            return fail(id, 'invalid request');
        }

        const run = async () : Promise<void> => {
            try {
                postJson(FrameType.Response, id, await answer(request));
            } catch (error) {
                fail(id, describeError(error));
            }
        };
        void run();
    }

    function openTcp(channelId: number, request: TcpOpenRequest) : void {
        let opened = false;
        let destroyed = false;
        let reason: string | undefined;
        try {
            guarded?.checkLiteral(request.host);
        } catch (error) {
            return fail(channelId, describeError(error));
        }
        const socket = net.connect({ host: request.host, port: request.port, noDelay: true, ...(guarded ? { lookup: guarded.lookup } : {}) });
        const timer = setTimeout(() => socket.destroy(new Error('connect timed out')), CONNECT_TIMEOUT_MS);

        const channel: Channel = {
            write(payload) {
                // The callback fires once the bytes are handed to the OS: the app's back-pressure.
                socket.write(payload, (error) => {
                    if (!error) {
                        post(FrameType.Event, channelId, WRITTEN);
                    }
                });
            },
            close() {
                // Flushes pending writes, then closes; the 'close' handler reports back.
                socket.destroySoon();
            },
            destroy() {
                destroyed = true;
                socket.destroy();
            },
        };
        channels.set(channelId, channel);

        socket.once('connect', () => {
            opened = true;
            clearTimeout(timer);
            post(FrameType.Response, channelId);
        });
        socket.on('data', (chunk) => post(FrameType.Data, channelId, chunk));
        socket.on('error', (error) => {
            reason = error.message;
        });
        socket.once('close', () => {
            clearTimeout(timer);
            if (channels.get(channelId) === channel) {
                channels.delete(channelId);
            }
            if (destroyed) {
                return;
            }
            if (opened) {
                post(FrameType.Close, channelId, Buffer.from(reason ?? ''));
            } else {
                fail(channelId, reason ?? 'connection failed');
            }
        });
    }

    function openHttp(channelId: number, request: HttpOpenRequest) : void {
        const controller = new AbortController();
        let destroyed = false;
        let reason: string | undefined;
        const abort = (why: string) : void => {
            reason ??= why;
            controller.abort();
        };
        const timer = setTimeout(() => abort(`timed out after ${request.timeoutMs} ms`), request.timeoutMs);

        const channel: Channel = {
            write: () => log(`bridge: data on http channel ${channelId} ignored`),
            close: () => abort('cancelled'),
            destroy() {
                destroyed = true;
                abort('page closed');
            },
        };
        channels.set(channelId, channel);

        const run = async () : Promise<void> => {
            let headSent = false;
            try {
                const dispatcher = dispatcherFor(request);
                const response = await fetch(request.url, {
                    method: request.method,
                    headers: request.headers,
                    ...(request.body !== undefined ? { body: Buffer.from(request.body, 'base64') } : {}),
                    // In Node, `manual` gives the redirect itself with its location (no opaque response).
                    redirect: request.redirect ?? 'follow',
                    signal: controller.signal,
                    ...(dispatcher ? { dispatcher } : {}),
                });

                const headers: Record<string, string> = {};
                response.headers.forEach((value, name) => {
                    // fetch gives each Set-Cookie on its own (they cannot be folded into one line): join them
                    // with ", " as Android and iOS do, or only the last cookie would reach the driver.
                    headers[name] = name === 'set-cookie' && headers[name] !== undefined ? `${headers[name]}, ${value}` : value;
                });
                // fetch has already decoded the body, so these would describe bytes the app never sees.
                delete headers['content-encoding'];
                delete headers['content-length'];
                const head: HttpResponseHead = { status: response.status, headers };
                postJson(FrameType.Response, channelId, head);
                headSent = true;

                if (response.body) {
                    for await (const chunk of response.body) {
                        post(FrameType.Data, channelId, chunk);
                    }
                }
                if (!destroyed) {
                    post(FrameType.Close, channelId);
                }
            } catch (error) {
                if (destroyed) {
                    return;
                }

                const message = reason ?? describeError(error);
                if (headSent) {
                    post(FrameType.Close, channelId, Buffer.from(message));
                } else {
                    fail(channelId, message);
                }
            } finally {
                clearTimeout(timer);
                if (channels.get(channelId) === channel) {
                    channels.delete(channelId);
                }
            }
        };
        void run();
    }

    function openWs(channelId: number, request: WsOpenRequest) : void {
        let opened = false;
        let destroyed = false;
        let failure: string | undefined;
        let socket: WebSocket;
        try {
            // undici's WebSocket takes request headers, which the browser's does not.
            socket = new WebSocket(request.url, {
                protocols: request.protocols,
                headers: request.headers,
                ...(guarded ? { dispatcher: guarded.dispatcher } : {}),
            });
        } catch (error) {
            return fail(channelId, describeError(error));
        }
        socket.binaryType = 'arraybuffer';
        const timer = setTimeout(() => {
            failure = 'connect timed out';
            socket.close();
        }, CONNECT_TIMEOUT_MS);

        const channel: Channel = {
            write(payload) {
                const kind = payload[0];
                const body = payload.subarray(1);
                if (kind === WsMessageKind.Text) {
                    socket.send(Buffer.from(body).toString('utf8'));
                } else if (kind === WsMessageKind.Binary) {
                    socket.send(body);
                } else {
                    return log(`bridge: ws message of unknown kind on channel ${channelId}`);
                }
                // WebSocket.send only queues; the queue is the socket's, as with a TCP write.
                post(FrameType.Event, channelId, WRITTEN);
            },
            close: () => socket.close(1000),
            destroy() {
                destroyed = true;
                socket.close(1000);
            },
        };
        channels.set(channelId, channel);

        socket.addEventListener('open', () => {
            opened = true;
            clearTimeout(timer);
            postJson(FrameType.Response, channelId, { protocol: socket.protocol });
        });
        socket.addEventListener('message', (event) => {
            const isText = typeof event.data === 'string';
            const body = isText ? Buffer.from(event.data as string, 'utf8') : Buffer.from(event.data as ArrayBuffer);
            const payload = Buffer.allocUnsafe(body.length + 1);
            payload[0] = isText ? WsMessageKind.Text : WsMessageKind.Binary;
            body.copy(payload, 1);
            post(FrameType.Data, channelId, payload);
        });
        socket.addEventListener('error', (event) => {
            failure ??= (event as { message?: string }).message ?? 'connection failed';
        });
        socket.addEventListener('close', (event) => {
            clearTimeout(timer);
            if (channels.get(channelId) === channel) {
                channels.delete(channelId);
            }
            if (destroyed) {
                return;
            }
            if (!opened) {
                return fail(channelId, failure ?? 'connection failed');
            }

            // An empty reason is a clean close (1000, or 1005 when the peer gave no code).
            const clean = event.code === 1000 || event.code === 1005;
            post(FrameType.Close, channelId, Buffer.from(clean ? '' : redactCredentials(`${event.code} ${event.reason || failure || ''}`.trim())));
        });
    }

    function open(channelId: number, payload: Uint8Array) : void {
        const request = parseOpen(payload);
        if (typeof request === 'string') {
            log(`bridge: refused an open request (${request})`);

            return fail(channelId, `invalid open request: ${request}`);
        }
        if (channels.has(channelId)) {
            return fail(channelId, 'channel id in use');
        }
        if (channels.size >= MAX_CHANNELS) {
            return fail(channelId, 'too many open channels');
        }

        switch (request.kind) {
            case 'tcp':
                return openTcp(channelId, request);
            case 'http':
                return openHttp(channelId, request);
            case 'ws':
                return openWs(channelId, request);
        }
    }

    return {
        receive(bytes) {
            let frame;
            try {
                frame = decodeFrame(bytes);
            } catch (error) {
                return log(`bridge: dropped a malformed frame (${describeError(error)})`);
            }

            switch (frame.type) {
                case FrameType.Request:
                    return handleRequest(frame.channelId, frame.payload);
                case FrameType.Open:
                    return open(frame.channelId, frame.payload);
                case FrameType.Data:
                    return channels.get(frame.channelId)?.write(frame.payload);
                case FrameType.Close:
                    return channels.get(frame.channelId)?.close();
                default:
                    log(`bridge: denied frame type ${frame.type}`);
            }
        },
        lifecycle(state) {
            const event: HostEvent = { type: 'lifecycle', state };
            postJson(FrameType.Event, HOST_EVENT_CHANNEL, event);
        },
        closeAll() {
            const open = [...channels.values()];
            channels.clear();
            for (const channel of open) {
                channel.destroy();
            }
        },
    };
}

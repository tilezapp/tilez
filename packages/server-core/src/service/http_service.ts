import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest } from 'fastify';
import { isHomeNetworkAddress, isInIpRange, parseIpAddress, type IpRange } from '@tilez/util';
import type { PairedClient, PairingStore } from '../pairing/pairing_store.ts';
import { browserName } from '../pairing/browser_name.ts';
import { HOME_SPACE, may, type Permission } from './permissions.ts';
import { createRateLimit } from './rate_limit.ts';
import { sendJson } from './responses.ts';
import { readSessionToken, sessionCookie } from './session.ts';

// The Tilez Service's HTTP side, on Fastify (the owner, 2026-10-24): modules bring routes and
// WebSocket endpoints, the service decides who may use them. Deny by default: a route names the
// permission it needs (permissions.ts) unless it says it is public, and so does every WebSocket
// endpoint, which is for paired browsers only. A paired browser shows its session cookie; a paired
// app (the native shells, Phase 3 E3) its token as `Authorization: Bearer`; its role says what it
// may do. Requests that change something, and every WebSocket, must come from a
// page of this server (Origin), so another site open in the same browser cannot use its session; a
// request with a bearer token is exempt, since a page of another site cannot add that header without
// this server allowing it (it sends no CORS headers). tilez-cloud's releases are
// published with a release key instead (`releases`), and nothing else.

/** A key that may publish releases, as the server that keeps such keys knows it. */
export interface ReleaseKey {
    id: string;
    name: string;
}

export interface RequestContext {
    request: FastifyRequest;
    reply: FastifyReply;
    url: URL;
    /** The paired browser or app that made the request; null when it is not paired. */
    client: PairedClient | null;
    /** On a `releases` route, the release key it came with; null elsewhere. */
    releaseKey: ReleaseKey | null;
    /** Whose dashboards the request is about: tilez-hub has one space (permissions.ts). */
    space: string;
    /** The browser's address, for rate limits. */
    remoteAddress: string;
    /**
     * Whether the device is on the home network (a private address, `isHomeNetworkAddress`); behind a
     * proxy only when the proxy said whose request it is (X-Forwarded-For), not the proxy's own address.
     */
    isHomeNetwork: boolean;
}

export interface Route {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    /** An exact path, or every path under a prefix that ends in '/'. */
    path: string;
    /** What a paired browser or app must be allowed to do, or `public` for anyone. */
    permission: Permission | 'public';
    /**
     * For the native apps before they have a token (pairing an app): a request that changes
     * something may come without an Origin, as long as it sends no cookie either; browsers always
     * send an Origin with such requests, so this does not open the route to other sites' pages.
     */
    forApps?: boolean;
    /**
     * Admin tasks, for a paired browser's session only (its cookie): a native app's token is refused
     * with 403 (the owner, 2026-10-16: admin tasks are done in a browser only).
     */
    browserOnly?: boolean;
    /** The largest body taken, in bytes; 413 above it. */
    bodyLimit?: number;
    /** Sends its answer on `context.reply`; what it returns is not used. */
    handle(context: RequestContext) : unknown;
}

export interface UpgradeContext {
    request: http.IncomingMessage;
    socket: Duplex;
    head: Buffer;
    client: PairedClient;
    remoteAddress: string;
}

export interface Upgrade {
    /** Always for paired browsers, and those allowed this. */
    permission: Permission;
    connect(context: UpgradeContext) : void;
}

/**
 * A device's own WebSocket, which no page opens (a display, docs/specs/displays.md DY-30): it comes
 * without a page's Origin or cookie, and the module learns who it is from its messages.
 */
export interface DeviceUpgrade {
    connect(context: Omit<UpgradeContext, 'client'>) : void;
}

/** A part of the service (pairing, the app, the bridge, the dashboards; later drivers, logs). */
export interface ServiceModule {
    name: string;
    routes?: readonly Route[];
    /** WebSocket endpoints by path. */
    upgrades?: Readonly<Record<string, Upgrade>>;
    /** Devices' own WebSocket endpoints by path (DeviceUpgrade). */
    deviceUpgrades?: Readonly<Record<string, DeviceUpgrade>>;
    close?() : void | Promise<void>;
}

export interface ServiceOptions {
    pairing: PairingStore;
    modules: readonly ServiceModule[];
    /**
     * Behind the owner's reverse proxy: serve only requests from these addresses (the proxy), and
     * take the browser's address and origin from the X-Forwarded-* headers it adds. Null: no proxy, plain
     * HTTP on this machine (tests, local checks).
     */
    proxy: { addresses: readonly IpRange[]; homeNetwork?: boolean } | null;
    /**
     * Open pairing: a browser that opens a page is paired at once, without a code. A function where
     * the admin sets it while the server runs (tilez-hub, docs/specs/hub-pairing.md HP-6).
     */
    openPairing?: boolean | (() => boolean);
    /**
     * Paired browsers, by their session cookie (`casa_session`). False on tilez-cloud, where a browser
     * is a site admin's account or nobody (cloud-accounts AC-25): the cookie is not read, and a page
     * of a browser that is not let in is refused rather than sent to pairing.
     */
    pairedBrowsers?: boolean;
    /**
     * The server's own space, `home`, holds dashboards and devices. False on tilez-cloud, where it is
     * retired (cloud-accounts AC-26): a site admin's session is in it only for what is the whole
     * server's, and its dashboards' and devices' routes are refused.
     */
    homeSpace?: boolean;
    /**
     * Devices are admins or readers (casa-server CS-24). False on tilez-hub, where every paired
     * device may do everything (hub-pairing HP-1): a role stored before is not looked at.
     */
    roles?: boolean;
    /**
     * tilez-hub's admin password (hub-pairing HP-2, HP-3): with one set, the admin tasks (`browserOnly`
     * routes) are for a browser signed in with it, and a browser that is not paired is sent to sign
     * in for the admin page's own pages.
     */
    admin?: { hasPassword() : boolean; hasSession(client: string) : boolean };
    /** Who knows the keys of the `releases` routes (app-updates AU-17); without it, those refuse every request. */
    releaseKeys?: { authenticate(key: string) : Promise<ReleaseKey | null> };
    /**
     * Another way a browser is known than pairing, by its own cookie: tilez-cloud's site admins,
     * accounts that are the server's administrators (cloud-accounts AC-19). Asked only when the
     * request is not of a paired device; what it gives is taken as a paired browser's.
     */
    principal?: (request: http.IncomingMessage) => PairedClient | null | Promise<PairedClient | null>;
    log: (message: string) => void;
}

/** Browsers paired without a code per address and 10 minutes: a page per browser, not a crawler's every request. */
const OPEN_PAIRINGS_PER_ADDRESS = 10;

/** A request body, unless its route takes more: pairing and names are small. */
const DEFAULT_BODY_LIMIT = 16 * 1024;

/**
 * The permissions over the whole server rather than one space: how tilez-cloud's services are used,
 * and the app's releases. Only devices of the first space, `home`, have them (CS-24's site admin, until accounts
 * have site admins, S9).
 */
const SERVER_WIDE: readonly Permission[] = ['services.admin', 'releases.admin'];

/** What a session in a retired `home` may still do (cloud-accounts AC-26): the pages, and what is the whole server's. */
const IN_RETIRED_HOME: readonly (Permission | 'public')[] = ['public', 'app', ...SERVER_WIDE];

export interface Service {
    listen(port: number, address?: string) : Promise<number>;
    close() : Promise<void>;
}

const SECURITY_HEADERS: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
};

/** What the access checks know of a route, kept in its Fastify config. */
interface Access {
    permission: Route['permission'];
    forApps: boolean;
    browserOnly: boolean;
}

function firstHeader(value: string | string[] | undefined) : string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * An address without the port some front ends write after it: Azure's gives `81.82.83.84:51234`, or
 * `[2001:db8::1]:51234`. The port is another for each connection, and limits are per address.
 */
function withoutPort(address: string) : string {
    const parts = /^(?:\[([^\]]+)\]|(\d+\.\d+\.\d+\.\d+))(?::\d+)?$/.exec(address);

    return parts?.[1] ?? parts?.[2] ?? address;
}

export function createService(options: ServiceOptions) : Service {
    const { pairing, modules, log, pairedBrowsers = true } = options;
    const upgrades = new Map(modules.flatMap((module) => Object.entries(module.upgrades ?? {})));
    const deviceUpgrades = new Map(modules.flatMap((module) => Object.entries(module.deviceUpgrades ?? {})));
    const openPairings = createRateLimit(OPEN_PAIRINGS_PER_ADDRESS, 10 * 60_000);

    /** Whether the request's connection comes from the proxy's addresses. */
    function fromProxyAddress(request: http.IncomingMessage) : boolean {
        const address = parseIpAddress(request.socket.remoteAddress ?? '');

        return address !== null && options.proxy !== null && options.proxy.addresses.some((range) => isInIpRange(address, range));
    }

    /**
     * Behind a proxy, whether the request came through it, so that its X-Forwarded-* headers are taken:
     * from its address. With the home network served directly too, only when it also says whose request it
     * is (X-Forwarded-For, which proxies send), so that a device of a home network in a proxy's range
     * (172.16.0.0/12, Docker's) is served as itself.
     */
    function viaProxy(request: http.IncomingMessage) : boolean {
        if (!options.proxy || !fromProxyAddress(request)) {
            return false;
        }

        return !options.proxy.homeNetwork || firstHeader(request.headers['x-forwarded-for']) !== undefined;
    }

    /**
     * A home network's device that reaches the server directly, over plain http (Front `homeNetwork`). Not
     * a request that says whose it is (X-Forwarded-For) from outside the proxy's addresses: that is a proxy
     * the server does not know, whose visitors (from the internet, may be) would all look like the proxy's
     * home address: refused, as before the home network was served, until CASA_PROXY_ADDRESSES names it.
     */
    function directFromHomeNetwork(request: http.IncomingMessage) : boolean {
        return options.proxy?.homeNetwork === true
            && !viaProxy(request)
            && firstHeader(request.headers['x-forwarded-for']) === undefined
            && isHomeNetworkAddress(request.socket.remoteAddress ?? '');
    }

    /** Whether the request is served: without a proxy, all (this machine's only); else through it, or directly from the home network. */
    function isServed(request: http.IncomingMessage) : boolean {
        return !options.proxy || viaProxy(request) || directFromHomeNetwork(request);
    }

    /** Whether a request comes from the home network: through a proxy, only when it said from where. */
    function isHomeNetworkOf(request: http.IncomingMessage) : boolean {
        if (options.proxy && viaProxy(request) && !firstHeader(request.headers['x-forwarded-for'])) {
            return false;
        }

        return isHomeNetworkAddress(remoteAddressOf(request));
    }

    function remoteAddressOf(request: http.IncomingMessage) : string {
        if (viaProxy(request)) {
            // The proxy appends the address it saw; anything before it the browser could have sent.
            const forwarded = firstHeader(request.headers['x-forwarded-for'])?.split(',').at(-1)?.trim();
            if (forwarded) {
                return withoutPort(forwarded);
            }
        }

        return request.socket.remoteAddress ?? 'unknown';
    }

    /** This server's origin as the browser sees it. */
    function originOf(request: http.IncomingMessage) : string | undefined {
        const proxied = viaProxy(request);
        const host = (proxied ? firstHeader(request.headers['x-forwarded-host']) : undefined) ?? request.headers.host;
        if (!host) {
            return undefined;
        }

        const scheme = proxied ? (firstHeader(request.headers['x-forwarded-proto']) ?? 'https') : 'http';

        return `${scheme}://${host}`;
    }

    const fromThisServer = (request: http.IncomingMessage) : boolean => {
        const origin = originOf(request);

        return origin !== undefined && request.headers.origin === origin;
    };

    /** The token of `Authorization: Bearer <token>`, which the native apps send. */
    function bearerToken(request: http.IncomingMessage) : string | undefined {
        return /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(request.headers.authorization ?? '')?.[1];
    }

    /**
     * The paired device, else the other principal, if any. `byCookie`: the browser said who it is by
     * a cookie (its session, or the principal's), not by a token. Without roles, every device is an admin.
     */
    async function signedIn(request: http.IncomingMessage) : Promise<{ client: PairedClient; byCookie: boolean } | null> {
        const cookieToken = pairedBrowsers ? readSessionToken(request.headers.cookie) : undefined;
        const token = cookieToken ?? bearerToken(request);
        const paired = token ? await pairing.authenticate(token) : null;
        // A display's token is for its own WebSocket only (displays.md DY-27): anywhere else it signs in as nobody.
        const client = paired?.kind === 'display' ? null : paired;

        if (!client) {
            const other = (await options.principal?.(request)) ?? null;

            return other ? { client: other, byCookie: true } : null;
        }

        return { client: options.roles === false ? { ...client, role: 'admin' } : client, byCookie: cookieToken !== undefined };
    }

    const isOpenPairing = () : boolean => (typeof options.openPairing === 'function' ? options.openPairing() : options.openPairing === true);

    const clientOf = async (request: http.IncomingMessage) : Promise<PairedClient | null> => (await signedIn(request))?.client ?? null;

    // Fastify's own log is off: the service logs what it decides, never a request's headers.
    const app = Fastify({ logger: false, bodyLimit: DEFAULT_BODY_LIMIT, return503OnClosing: false });

    // Bodies as text, whatever their type: a dashboard is kept exactly as it was sent, and each
    // route reads its body itself (responses.ts).
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => done(null, body));
    // But bytes as bytes: the files of an app release (app-updates AU-17).
    app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

    /** A refusal from the access checks: returning the reply ends the request there. */
    function refuse(reply: FastifyReply, status: number, error: string) : FastifyReply {
        sendJson(reply, status, { error });

        return reply;
    }

    /** The access checks of every request, before its route; a 404 gets only the first of them. */
    async function checkAccess(request: FastifyRequest, reply: FastifyReply) : Promise<FastifyReply | undefined> {
        reply.headers(SECURITY_HEADERS);
        const raw = request.raw;
        if (!isServed(raw)) {
            log(firstHeader(raw.headers['x-forwarded-for']) !== undefined && !fromProxyAddress(raw)
                ? `service: refused a request through a reverse proxy at ${raw.socket.remoteAddress}, which is not in CASA_PROXY_ADDRESSES: add its address there`
                : `service: refused a request from ${raw.socket.remoteAddress}, which is not the proxy (CASA_PROXY_ADDRESSES)${options.proxy?.homeNetwork ? ' nor on the home network' : ''}`);

            return refuse(reply, 403, 'only through the reverse proxy');
        }

        const route = request.routeOptions.config as Partial<Access>;
        if (route.permission === undefined) {
            return undefined;
        }

        // A release key, and only a release key: a device's token or a session cookie is not one.
        if (route.permission === 'releases') {
            const token = bearerToken(raw);
            const key = token === undefined ? null : ((await options.releaseKeys?.authenticate(token)) ?? null);
            if (!key) {
                return refuse(reply, 401, 'A release key is needed: make one with the server\'s command line (release-key add).');
            }

            request.releaseKey = key;

            return undefined;
        }

        const method = raw.method ?? 'GET';
        if (method !== 'GET' && method !== 'HEAD' && !fromThisServer(raw)) {
            const bearer = bearerToken(raw);
            const isApp = (bearer !== undefined && (await pairing.authenticate(bearer)) !== null)
                || (route.forApps === true && raw.headers.origin === undefined && raw.headers.cookie === undefined);
            if (!isApp) {
                return refuse(reply, 403, 'not from a page of this server');
            }
        }

        const found = await signedIn(raw);
        let client = found?.client ?? null;
        const asksForPage = method === 'GET' && (raw.headers.accept ?? '').includes('text/html');
        if (route.permission !== 'public' && !client && isOpenPairing() && asksForPage) {
            const remoteAddress = remoteAddressOf(raw);
            if (!openPairings.take(remoteAddress)) {
                return refuse(reply, 429, 'too many new browsers from this address');
            }

            const paired = await pairing.pairWithoutCode(browserName(raw.headers['user-agent']));
            reply.header('Set-Cookie', sessionCookie(paired.token));
            client = paired.client;
            log(`pairing: paired "${client.name}" without a code (${client.id}, ${remoteAddress})`);
        }
        if (route.browserOnly && client && found?.byCookie !== true) {
            return refuse(reply, 403, 'This is done on the Tilez Hub\'s admin page, in a browser.');
        }
        // With an admin password, the admin tasks are for a browser signed in with it (hub-pairing HP-2).
        if (route.browserOnly && client && options.admin?.hasPassword() && !options.admin.hasSession(client.id)) {
            return refuse(reply, 403, 'The admin password is needed: sign in at /signin.');
        }
        if (route.permission !== 'public' && !client) {
            // A page asked for by a browser that is not paired goes to pairing, and back to that page
            // after (/dash/main-tablet, say: settings §4.7); the admin page's, to the admin's sign-in
            // where the hub has an admin password (HP-3).
            if (asksForPage && pairedBrowsers) {
                const asked = new URL(raw.url ?? '/', 'http://service').pathname;
                const next = asked === '/' ? '' : `?next=${encodeURIComponent(asked)}`;
                const isAdminPage = asked === '/admin' || asked.startsWith('/admin/');

                return reply.redirect(`${isAdminPage && options.admin?.hasPassword() ? '/signin' : '/pair'}${next}`, 302);
            }

            return refuse(reply, 401, 'not paired');
        }
        if (route.permission !== 'public' && client && !may(client.role, route.permission)) {
            return refuse(reply, 403, `This device is a ${client.role} on this Tilez Hub and may not do this. An admin can change that on the server's admin page.`);
        }

        // What is the whole server's, not a space's, is only for the server's own space: on tilez-cloud
        // a device of anyone's space is that space's admin, not the server's (cloud-spaces SP-1).
        if (client && SERVER_WIDE.includes(route.permission as Permission) && (client.space ?? HOME_SPACE) !== HOME_SPACE) {
            return refuse(reply, 403, 'This is for the server\'s own administrators.');
        }
        if (client && options.homeSpace === false && (client.space ?? HOME_SPACE) === HOME_SPACE && !IN_RETIRED_HOME.includes(route.permission)) {
            return refuse(reply, 403, 'This server keeps no dashboards or devices of its own: they are in the homes.');
        }

        request.client = client;

        return undefined;
    }

    app.decorateRequest('client', null);
    app.decorateRequest('releaseKey', null);
    app.addHook('onRequest', checkAccess);

    // A cookie is Secure over https only: a hub reached at a plain-http address on the LAN (http://hub.lan,
    // a proxy without TLS) never kept its session otherwise, and every request after the page was refused
    // (the owner, 2026-11-06: a black screen). Only when a proxy says so (X-Forwarded-Proto: http), or for a
    // request straight from the home network. Without proxy addresses (CASA_PROXY_ADDRESSES=off) the server
    // is this machine's alone, at http://localhost, where Chrome keeps a Secure cookie; Safari does not,
    // so it cannot use a hub set up so, such as the browser-check kit's, only one reached at its address
    // on the home network (the Mac's results, docs/mac-checks/results/2026-12-16-hub-presence.md).
    app.addHook('onSend', async (request, reply, payload) => {
        const isPlainHttp = viaProxy(request.raw) ? firstHeader(request.raw.headers['x-forwarded-proto']) === 'http' : directFromHomeNetwork(request.raw);
        const cookies = reply.getHeader('set-cookie');

        if (isPlainHttp && cookies !== undefined) {
            const insecure = (cookie: string) : string => cookie.replace(/; ?Secure(?=;|$)/gi, '');

            // Set again, not added: Fastify adds to the cookies a reply has.
            reply.removeHeader('set-cookie');
            reply.header('set-cookie', Array.isArray(cookies) ? cookies.map((cookie) => insecure(String(cookie))) : insecure(String(cookies)));
        }

        return payload;
    });

    for (const route of modules.flatMap((module) => module.routes ?? [])) {
        const config: Access = { permission: route.permission, forApps: route.forApps === true, browserOnly: route.browserOnly === true };
        app.route({
            method: route.method,
            url: route.path.endsWith('/') ? `${route.path}*` : route.path,
            config,
            ...(route.bodyLimit === undefined ? {} : { bodyLimit: route.bodyLimit }),
            handler: async (request, reply) => {
                const url = new URL(request.url, 'http://service');
                await route.handle({ request, reply, url, client: request.client, releaseKey: request.releaseKey, space: request.client?.space ?? HOME_SPACE, remoteAddress: remoteAddressOf(request.raw), isHomeNetwork: isHomeNetworkOf(request.raw) });

                // Sent by the route: returning the reply tells Fastify not to wait for a value.
                return reply;
            },
        });
    }

    app.setNotFoundHandler((_request, reply) => sendJson(reply, 404, { error: 'not found' }));
    app.setErrorHandler((error: FastifyError, request, reply) => {
        // Fastify's own refusals (a body too large, a malformed request) keep their status.
        if (error.statusCode !== undefined && error.statusCode < 500) {
            return void sendJson(reply, error.statusCode, { error: error.statusCode === 413 ? 'The request is too large.' : 'bad request' });
        }

        log(`service: ${request.method} ${request.url}: ${error.message}`);
        if (reply.sent) {
            return void request.raw.destroy();
        }

        return refuse(reply, 500, 'internal error');
    });

    function refuseUpgrade(socket: Duplex, status: number, reason: string) : void {
        socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }

    // The bridge's WebSockets stay on `ws`, on Fastify's server. Asynchronous, as the device is
    // looked up in its store: the socket waits, and is closed if the lookup fails.
    async function upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer) : Promise<void> {
        socket.on('error', () => socket.destroy());
        if (!isServed(request)) {
            return refuseUpgrade(socket, 403, 'Forbidden');
        }
        const pathname = new URL(request.url ?? '/', 'http://service').pathname;
        // A device's own connection: its module checks who it is (DeviceUpgrade).
        const device = deviceUpgrades.get(pathname);
        if (device) {
            return device.connect({ request, socket, head, remoteAddress: remoteAddressOf(request) });
        }
        const endpoint = upgrades.get(pathname);
        if (!endpoint) {
            return refuseUpgrade(socket, 404, 'Not Found');
        }
        if (!fromThisServer(request)) {
            log(`service: refused a WebSocket to ${pathname} from origin ${request.headers.origin ?? '(none)'}`);

            return refuseUpgrade(socket, 403, 'Forbidden');
        }

        const client = await clientOf(request);
        if (!client) {
            return refuseUpgrade(socket, 401, 'Unauthorized');
        }
        if (!may(client.role, endpoint.permission)) {
            return refuseUpgrade(socket, 403, 'Forbidden');
        }
        if (options.homeSpace === false && (client.space ?? HOME_SPACE) === HOME_SPACE && !IN_RETIRED_HOME.includes(endpoint.permission)) {
            return refuseUpgrade(socket, 403, 'Forbidden');
        }

        endpoint.connect({ request, socket, head, client, remoteAddress: remoteAddressOf(request) });
    }

    const server = app.server;
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        upgrade(request, socket, head).catch((error: unknown) => {
            log(`service: a WebSocket to ${request.url ?? '/'} failed: ${error instanceof Error ? error.message : String(error)}`);
            socket.destroy();
        });
    });

    return {
        // Listened on directly, as before: Fastify's listen() takes localhost, not every address, by default.
        async listen(port, address) {
            await app.ready();

            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, address, () => {
                    server.off('error', reject);
                    resolve((server.address() as AddressInfo).port);
                });
            });
        },
        async close() {
            for (const module of modules) {
                await module.close?.();
            }
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
        },
    };
}

declare module 'fastify' {
    interface FastifyRequest {
        /** The paired browser or app, after the access checks; null when it is not paired. */
        client: PairedClient | null;
        /** The release key of a request that publishes a release, after the access checks; null otherwise. */
        releaseKey: ReleaseKey | null;
    }
}

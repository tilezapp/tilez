import { readAllBytes, type Bridge } from '@tilez/bridge';

// The dashboards the Tilez Hub keeps (requirements S-1, S-1a, S-2 and S-5 in
// docs/specs/dashboard-editor.md; the server's dashboards module). How the app reaches the server
// depends on the host:
// - In a browser, the page came from the server: it calls the server on its own origin with its
//   session cookie. Not through the browser bridge, which serves the LAN and refuses the server's
//   own address (decision §11, 2026-10-16).
// - In a native shell, the server is the one the user paired the app with: requests go through the
//   bridge's `net.http`, like every other request, with the token the server gave at pairing. The
//   address and the token are kept in the app's storage; the token is never logged or shown.

/** The server and the app's token, in a native shell. */
export const SERVER_PATH = 'casa-server.json';
/** The same for Tilez Cloud, which a device is paired with beside its Tilez Hub (settings ST-10). */
export const CLOUD_PATH = 'tilez-cloud.json';
/** Tilez Cloud's address, as the shells know it for their updates (app-updates QAU-3). */
export const CASA_CLOUD_URL = 'https://cloud.tilezapp.com';
/** For checks against a tilez-cloud run locally: set from developer tools only, as the shells' CASA_UPDATES_SERVER is for updates. */
const DEV_CLOUD_URL_KEY = 'casa.dev.cloudUrl';

/** Where Tilez Cloud is: `cloud.tilezapp.com`, unless a check pointed this page at another (`localStorage['casa.dev.cloudUrl']`). */
export function casaCloudUrl() : string {
    try {
        return localStorage.getItem(DEV_CLOUD_URL_KEY) ?? CASA_CLOUD_URL;
    } catch {
        return CASA_CLOUD_URL;
    }
}

/** The two servers a device may be paired with at once: its Tilez Hub (`casa`, at home) and Tilez Cloud (`cloud`). */
export type ServerStore = 'casa' | 'cloud';

const pairingPath = (store: ServerStore) : string => (store === 'cloud' ? CLOUD_PATH : SERVER_PATH);

const TIMEOUT_MS = 15_000;
/** The header a hub gives a dashboard's id in (hub-usability.md HB-5). */
const DASHBOARD_ID_HEADER = 'tilez-dashboard-id';

export interface ServerDashboard {
    /** Kept through renames (hub-usability.md HB-5); absent from a server without ids (Tilez Cloud, for now). */
    id?: string;
    name: string;
    version: string;
    updated: string;
    size: number;
    /** The schema version the file is in; null when it says none, absent from a server before A-12. */
    schemaVersion?: number | null;
}

export type ServerLink = { kind: 'page' } | { kind: 'app'; url: string; token: string };

/** What a server says it is and offers (`GET /api/server`, CS-3). Values this app does not know are kept, and shown as they are. */
export interface ServerInfo {
    /** `tilez-pico` (the Pico store), `tilez-hub` (a home server) or `tilez-cloud` (the cloud): CS-1, CS-3; before 2026-10-30 `tiny-store`, `local-admin`, `public-server`. */
    kind: string;
    version: string;
    /** `dashboards`, `admin`, `secrets`, `drivers`, `bridge`; `presence`: a hub takes an app's word of what it shows (hub-usability.md HB-18). */
    offers: string[];
    /**
     * How a device gets in: `code` (a pairing code), `open` (no code), `pin` (a Tilez Hub's PIN, typed
     * where a code goes: hub-pairing.md HP-12), `password` (a Tilez Hub's user, before 2026-11-13).
     */
    signIn: string[];
    /** A Tilez Hub's name, as it announces itself on the home network (hub-usability.md HB-11, HB-15). */
    name?: string;
}

export class ServerError extends Error {
    override name = 'ServerError';
    readonly status: number;
    readonly issues: readonly string[];

    constructor(message: string, status = 0, issues: readonly string[] = []) {
        super(message);
        this.status = status;
        this.issues = issues;
    }
}

/** The name a device pairs as: "Tilez on Windows", "Tilez on iPad", "Tilez on SM-X710" (an Android model). */
export function deviceName(info: { platform: string; model: string }) : string {
    const desktops: Record<string, string> = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' };
    const desktop = desktops[info.platform];

    if (desktop) {
        return `Tilez on ${desktop}`;
    }

    if (info.platform === 'ios') {
        return `Tilez on ${/^iPad/i.test(info.model) ? 'iPad' : /^iPhone/i.test(info.model) ? 'iPhone' : 'iOS'}`;
    }

    return `Tilez on ${info.model || info.platform}`.slice(0, 60);
}

/** In a browser no shell announces itself: the page came from the Tilez Hub. */
export const isServerPage = () : boolean => (globalThis as { casaHost?: unknown }).casaHost === undefined;

/** An iPad's Safari, which presents itself as a Mac (a desktop-class page): it has a touch screen. */
export const isIPadAsMac = () : boolean => typeof navigator !== 'undefined' && /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;

/**
 * Tells the Tilez Hub that served this page that this browser is an iPad: the name the hub gave it
 * as it joined without a code, "Safari on Mac", becomes "Safari on iPad". A name given by hand stays.
 */
export async function tellHubIsIPad(bridge: Bridge) : Promise<void> {
    const answer = await call(bridge, { kind: 'page' }, 'POST', '/api/session/ipad');

    if (answer.status !== 200) {
        throw errorOf(answer, 'Telling the hub this is an iPad failed');
    }
}

/**
 * How this device reaches its Tilez Hub, or Tilez Cloud (`store`); undefined when it has not been
 * paired with it. A browser's server is the one that served the page, and it has no Tilez Cloud.
 */
export async function serverLink(bridge: Bridge, store: ServerStore = 'casa') : Promise<ServerLink | undefined> {
    if (isServerPage()) {
        return store === 'casa' ? { kind: 'page' } : undefined;
    }

    const stored = await bridge.storage.read(pairingPath(store));
    if (!stored) {
        return undefined;
    }

    try {
        const parsed = JSON.parse(new TextDecoder().decode(stored)) as Partial<{ url: string; token: string }>;

        return typeof parsed.url === 'string' && typeof parsed.token === 'string' ? { kind: 'app', url: parsed.url, token: parsed.token } : undefined;
    } catch {
        return undefined;
    }
}

/** The server's address for the user: this page's, or the one the app was paired with. */
export function describeServer(link: ServerLink) : string {
    return link.kind === 'page' ? location.origin : link.url;
}

interface Answer {
    status: number;
    etag: string | undefined;
    /** A dashboard's id, from a read of it (`Tilez-Dashboard-Id`). */
    dashboardId: string | undefined;
    text: string;
}

export async function call(bridge: Bridge, link: ServerLink, method: string, path: string, body?: string, headers: Record<string, string> = {}) : Promise<Answer> {
    if (link.kind === 'page') {
        const response = await fetch(path, { method, headers, body: body ?? null, credentials: 'same-origin', cache: 'no-store' });

        return { status: response.status, etag: response.headers.get('etag') ?? undefined, dashboardId: response.headers.get(DASHBOARD_ID_HEADER) ?? undefined, text: await response.text() };
    }

    const response = await bridge.net.http.request({
        method,
        url: new URL(path, link.url).href,
        // No token before pairing.
        headers: link.token === '' ? headers : { ...headers, authorization: `Bearer ${link.token}` },
        ...(body === undefined ? {} : { body: new TextEncoder().encode(body) }),
        timeoutMs: TIMEOUT_MS,
    });
    const bytes = await readAllBytes(response.body);

    return { status: response.status, etag: response.headers.etag, dashboardId: response.headers[DASHBOARD_ID_HEADER], text: new TextDecoder().decode(bytes) };
}

export function errorOf(answer: Answer, doing: string) : ServerError {
    let message = `${doing}: something went wrong there (error ${answer.status})`;
    let issues: string[] = [];
    try {
        const parsed = JSON.parse(answer.text) as { error?: unknown; issues?: unknown };
        if (typeof parsed.error === 'string') {
            message = `${doing}: ${parsed.error}`;
        }
        if (Array.isArray(parsed.issues)) {
            issues = parsed.issues.filter((issue): issue is string => typeof issue === 'string');
        }
    } catch {
        // Not JSON: the status says enough.
    }
    if (answer.status === 401) {
        // Tilez Hub or Tilez Cloud alike: the link does not say which.
        message = `${doing}: this device no longer has access. Link it again in Settings → Dashboard storage.`;
    }

    return new ServerError(message, answer.status, issues);
}

const pathOf = (name: string) : string => `/api/dashboards/${encodeURIComponent(name)}`;
const versionOf = (etag: string | undefined) : string => (etag ?? '').replace(/^"|"$/g, '');

/**
 * Pairs this app with a Tilez Hub by a code from it (the server's command line, or its admin page
 * in a browser), and keeps the address and the token. For the native shells.
 */
export async function pairWithServer(bridge: Bridge, url: string, code: string, name: string, store: ServerStore = 'casa') : Promise<void> {
    const base = new URL(url.trim());
    if (base.protocol !== 'https:' && base.protocol !== 'http:') {
        throw new ServerError('The address must start with https:// or http://.');
    }

    const answer = await call(bridge, { kind: 'app', url: base.origin, token: '' }, 'POST', '/api/apps/pair', JSON.stringify({ code: code.trim(), name }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Couldn\'t join');
    }

    const { token } = JSON.parse(answer.text) as { token: string };
    await bridge.storage.write(pairingPath(store), new TextEncoder().encode(`${JSON.stringify({ url: base.origin, token })}\n`));
}

/**
 * Signs this app in to a Tilez Hub with users (casa-server CS-19: its `/api/server` says
 * `password`), and keeps the address and the device token it gives; the password is not kept.
 */
export async function signInToServer(bridge: Bridge, url: string, user: string, password: string, device: string, store: ServerStore = 'casa') : Promise<void> {
    const base = new URL(url.trim());
    if (base.protocol !== 'https:' && base.protocol !== 'http:') {
        throw new ServerError('The address must start with https:// or http://.');
    }

    const answer = await call(bridge, { kind: 'app', url: base.origin, token: '' }, 'POST', '/api/apps/signin', JSON.stringify({ user: user.trim(), password, device }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Signing in failed');
    }

    const { token } = JSON.parse(answer.text) as { token: string };
    await bridge.storage.write(pairingPath(store), new TextEncoder().encode(`${JSON.stringify({ url: base.origin, token })}\n`));
}

/** Keeps the pairing a Tilez Cloud answer gave, as Tilez Cloud's. */
async function keepCloudToken(bridge: Bridge, url: string, text: string) : Promise<void> {
    const { token } = JSON.parse(text) as { token: string };

    await bridge.storage.write(CLOUD_PATH, new TextEncoder().encode(`${JSON.stringify({ url, token })}
`));
}

/** Create your home (accounts-and-storage AS-15): a home on Tilez Cloud for this device, nothing typed. */
export async function createCloudHome(bridge: Bridge, name: string) : Promise<void> {
    const url = casaCloudUrl();
    const answer = await call(bridge, { kind: 'app', url, token: '' }, 'POST', '/api/spaces', JSON.stringify({ name }), { 'content-type': 'application/json' });
    if (answer.status !== 201) {
        throw errorOf(answer, 'Creating your home failed');
    }

    await keepCloudToken(bridge, url, answer.text);
}

/** Join your home (AS-17): with the code another device of the home shows (Add a device, AS-16). */
export async function joinCloudHome(bridge: Bridge, code: string, name: string) : Promise<void> {
    const url = casaCloudUrl();
    const answer = await call(bridge, { kind: 'app', url, token: '' }, 'POST', '/api/apps/pair', JSON.stringify({ code: code.trim(), name }), { 'content-type': 'application/json' });
    if (answer.status === 403) {
        throw new ServerError('That code does not work. Codes work once, for 10 minutes: ask your other device for a new one.', 403);
    }
    if (answer.status !== 200) {
        throw errorOf(answer, 'Joining your home failed');
    }

    await keepCloudToken(bridge, url, answer.text);
}

/** Add a device (AS-16): a code that lets one device into this home, once, for 10 minutes. */
export async function makeDeviceCode(bridge: Bridge, link: ServerLink) : Promise<{ code: string; expires: string }> {
    const answer = await call(bridge, link, 'POST', '/api/spaces/code');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Making a code failed');
    }

    return JSON.parse(answer.text) as { code: string; expires: string };
}

/** The devices of this device's home on Tilez Cloud, which one is this one, and the home's login (AS-21). */
export interface HomeDevices {
    devices: { id: string; name: string; paired: string; lastSeen: string }[];
    self: string | undefined;
    hasLogin: boolean;
    login?: string;
}

export async function readHomeDevices(bridge: Bridge, link: ServerLink) : Promise<HomeDevices> {
    const answer = await call(bridge, link, 'GET', '/api/spaces/devices');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Reading your home failed');
    }

    return JSON.parse(answer.text) as HomeDevices;
}

/** Removes a device from the home; this device's own id: it leaves (and forgets the home, `leaveCloudHome`). */
export async function removeHomeDevice(bridge: Bridge, link: ServerLink, id: string) : Promise<void> {
    const answer = await call(bridge, link, 'DELETE', `/api/spaces/devices/${encodeURIComponent(id)}`);
    if (answer.status !== 200) {
        throw errorOf(answer, 'Removing the device failed');
    }
}

/** This device out of its home on Tilez Cloud, which keeps nothing of it here (AS-20). */
export async function leaveCloudHome(bridge: Bridge, link: ServerLink, self: string) : Promise<void> {
    await removeHomeDevice(bridge, link, self);
    await bridge.storage.remove(CLOUD_PATH);
}

/** Add a login (AS-18): mails a code to the address. */
export async function askLoginCode(bridge: Bridge, link: ServerLink, email: string) : Promise<void> {
    const answer = await call(bridge, link, 'POST', '/api/spaces/login-code', JSON.stringify({ email: email.trim() }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Sending the code failed');
    }
}

/**
 * The address and its mailed code become the home's login. An address with a login already: `taken`,
 * and the code still signs this device in with it (QAS-3).
 */
export async function addHomeLogin(bridge: Bridge, link: ServerLink, email: string, code: string) : Promise<{ login: string } | { taken: true }> {
    const answer = await call(bridge, link, 'POST', '/api/spaces/login', JSON.stringify({ email: email.trim(), code: code.trim() }), { 'content-type': 'application/json' });
    const body = JSON.parse(answer.text || '{}') as { login?: string; taken?: boolean };

    if (answer.status === 409 && body.taken === true) {
        return { taken: true };
    }
    if (answer.status !== 200 || typeof body.login !== 'string') {
        throw errorOf(answer, 'Adding the login failed');
    }

    return { login: body.login };
}

/** Asks Tilez Cloud to mail a sign-in code to the address (cloud-simple-sign-in SI-3). */
export async function askEmailCode(bridge: Bridge, email: string) : Promise<void> {
    const answer = await call(bridge, { kind: 'app', url: casaCloudUrl(), token: '' }, 'POST', '/api/spaces/email-code', JSON.stringify({ email: email.trim() }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Sending the code failed');
    }
}

/**
 * Signs this device in with the mailed code, and keeps the pairing as Tilez Cloud's: in the account's
 * home, made by itself for a new account (SI-4, SI-5); `isNew` when it was, its keys still to be made
 * here. An account with a second step is not signed in by a mail alone: `secondStep`, with why.
 */
export async function signInWithEmailCode(bridge: Bridge, email: string, code: string, name: string) : Promise<{ isNew: boolean } | { secondStep: string }> {
    const url = casaCloudUrl();
    const answer = await call(bridge, { kind: 'app', url, token: '' }, 'POST', '/api/spaces/email-sign-in', JSON.stringify({ email: email.trim(), code: code.trim(), name }), { 'content-type': 'application/json' });
    const body = JSON.parse(answer.text || '{}') as { token?: string; isNew?: boolean; secondStep?: boolean; error?: string };

    if (answer.status === 403 && body.secondStep === true) {
        return { secondStep: body.error ?? 'This account signs in with a second step.' };
    }

    if (answer.status !== 200 || typeof body.token !== 'string') {
        throw errorOf(answer, 'Signing in failed');
    }

    await bridge.storage.write(CLOUD_PATH, new TextEncoder().encode(`${JSON.stringify({ url, token: body.token })}\n`));

    return { isNew: body.isNew === true };
}

/** A device's sign-in with a Tilez Cloud account, as it waits for the account's approval (cloud-accounts AC-13). */
export interface DeviceSignIn {
    deviceCode: string;
    /** XXXX-XXXX, shown on the device. */
    userCode: string;
    /** The account page that approves it, with the code: for a QR code and a link. */
    verifyUrl: string;
    expires: string;
    /** Seconds between asking whether it was approved. */
    interval: number;
}

/** Asks Tilez Cloud to sign this device in with an account: the code to show. */
export async function startDeviceSignIn(bridge: Bridge, name: string) : Promise<DeviceSignIn> {
    const answer = await call(bridge, { kind: 'app', url: casaCloudUrl(), token: '' }, 'POST', '/api/spaces/device-code', JSON.stringify({ name }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Signing in failed');
    }

    return JSON.parse(answer.text) as DeviceSignIn;
}

/**
 * Whether the account approved this device yet. Approved, the device keeps the pairing as Tilez
 * Cloud's, in the space chosen; `isNew` when that space is new, its keys still to be made here.
 */
export async function pollDeviceSignIn(bridge: Bridge, deviceCode: string) : Promise<{ status: 'waiting' } | { status: 'approved'; isNew: boolean } | { status: 'denied' | 'expired'; message: string }> {
    const url = casaCloudUrl();
    const answer = await call(bridge, { kind: 'app', url, token: '' }, 'POST', '/api/spaces/device-token', JSON.stringify({ deviceCode }), { 'content-type': 'application/json' });
    const body = JSON.parse(answer.text || '{}') as { status?: string; token?: string; isNew?: boolean; error?: string };

    if (answer.status === 202) {
        return { status: 'waiting' };
    }

    if (answer.status === 200 && typeof body.token === 'string') {
        await bridge.storage.write(CLOUD_PATH, new TextEncoder().encode(`${JSON.stringify({ url, token: body.token })}\n`));

        return { status: 'approved', isNew: body.isNew === true };
    }

    if (answer.status === 403 || answer.status === 410) {
        return { status: answer.status === 403 ? 'denied' : 'expired', message: body.error ?? 'Start again.' };
    }

    throw errorOf(answer, 'Signing in failed');
}

/** Deletes this device's space on Tilez Cloud with everything in it (SP-8), and forgets the pairing. */
export async function deleteCloudSpace(bridge: Bridge, link: ServerLink) : Promise<void> {
    const answer = await call(bridge, link, 'DELETE', '/api/spaces/current');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Deleting the home failed');
    }

    await bridge.storage.remove(CLOUD_PATH);
}

/** This device as the server knows it: its pairing. */
export interface ServerSession {
    paired: boolean;
    client?: PairedClient;
}

export async function readSession(bridge: Bridge, link: ServerLink) : Promise<ServerSession> {
    const answer = await call(bridge, link, 'GET', '/api/session');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Asking the server who this is failed');
    }

    return JSON.parse(answer.text) as ServerSession;
}

/** A Tilez Hub's admin password (hub-pairing.md HP-1 to HP-5): whether it has one, and whether this browser may use the admin page. */
export interface AdminState {
    hasPassword: boolean;
    signedIn: boolean;
}

export async function readAdminState(bridge: Bridge, link: ServerLink) : Promise<AdminState> {
    const answer = await call(bridge, link, 'GET', '/api/admin');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Asking the server about its admin password failed');
    }

    return JSON.parse(answer.text) as AdminState;
}

/** Sets, changes (with the current one) or removes (`null`) the admin password. */
export async function setAdminPassword(bridge: Bridge, link: ServerLink, current: string | undefined, password: string | null) : Promise<void> {
    const answer = await call(bridge, link, 'POST', '/api/admin/password', JSON.stringify({ ...(current === undefined ? {} : { current }), password }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, password === null ? 'Removing the admin password failed' : current === undefined ? 'Setting the admin password failed' : 'Changing the admin password failed');
    }
}

/** Ends this browser's admin session; it stays paired (HP-3). */
export async function adminSignOut(bridge: Bridge, link: ServerLink) : Promise<void> {
    const answer = await call(bridge, link, 'POST', '/api/admin/signout');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Signing out failed');
    }
}

const strings = (value: unknown) : string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

/** Whether a server of this kind is Tilez Cloud: `tilez-cloud`, or `casa-cloud` before the name Tilez (2026-11-04). */
export const isCloudKind = (kind: string | undefined) : boolean => kind === 'tilez-cloud' || kind === 'casa-cloud';

/**
 * What a server is and offers (CS-3), from its link or, before pairing, its address. Undefined from
 * a server that does not say: one older than this, or not a Tilez Hub. Thrown when it cannot be reached.
 */
export async function readServerInfo(bridge: Bridge, server: ServerLink | string) : Promise<ServerInfo | undefined> {
    const link: ServerLink = typeof server === 'string' ? { kind: 'app', url: new URL(server.trim()).origin, token: '' } : server;
    const answer = await call(bridge, link, 'GET', '/api/server');
    if (answer.status !== 200) {
        return undefined;
    }

    try {
        const parsed = JSON.parse(answer.text) as Partial<Record<keyof ServerInfo, unknown>>;
        if (typeof parsed.kind !== 'string') {
            return undefined;
        }

        const name = typeof parsed.name === 'string' && parsed.name.trim() !== '' ? parsed.name.trim() : undefined;

        return { kind: parsed.kind, version: typeof parsed.version === 'string' ? parsed.version : '', offers: strings(parsed.offers), signIn: strings(parsed.signIn), ...(name ? { name } : {}) };
    } catch {
        return undefined;
    }
}

/**
 * The names the kinds are shown by (casa-server CS-3), with those servers said before the name Tilez
 * (2026-11-04), and before the split (2026-10-30).
 */
const KIND_NAMES: Record<string, string> = {
    'tilez-pico': 'Tilez Pico',
    'tilez-hub': 'Tilez Hub',
    'tilez-cloud': 'Tilez Cloud',
    'casa-pico': 'Tilez Pico',
    'casa-node': 'Tilez Hub',
    'casa-cloud': 'Tilez Cloud',
    'tiny-store': 'Tilez Pico',
    'local-admin': 'Tilez Hub',
    'public-server': 'Tilez Cloud',
};
/** "Tilez Hub 0.1.0", for Settings: the version without its build. */
export function describeServerInfo(info: ServerInfo) : string {
    const kind = KIND_NAMES[info.kind] ?? info.kind;
    const version = info.version.split('+')[0] ?? info.version;

    return `${kind}${version ? ` ${version}` : ''}`;
}

export async function listServerDashboards(bridge: Bridge, link: ServerLink) : Promise<ServerDashboard[]> {
    const answer = await call(bridge, link, 'GET', '/api/dashboards');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Listing the dashboards failed');
    }

    return (JSON.parse(answer.text) as { dashboards: ServerDashboard[] }).dashboards;
}

export async function readServerDashboard(bridge: Bridge, link: ServerLink, name: string) : Promise<{ text: string; version: string; id?: string }> {
    const answer = await call(bridge, link, 'GET', pathOf(name));
    if (answer.status !== 200) {
        throw errorOf(answer, `Reading "${name}" failed`);
    }

    // With its credentials: the hub and Tilez Cloud give them back as they keep them (SI-13).
    return { text: answer.text, version: versionOf(answer.etag), ...(answer.dashboardId === undefined ? {} : { id: answer.dashboardId }) };
}

/** Over the version this device had, as a new dashboard, or over whatever the server has. */
export type WriteCondition = { version: string } | 'new' | 'overwrite';

export type WriteResult = { ok: true; version: string; id?: string } | { ok: false; current: string | undefined };

/** Saves a dashboard on the server. A save over a version other than `condition` is refused, not thrown (S-5). */
export async function writeServerDashboard(bridge: Bridge, link: ServerLink, name: string, text: string, condition: WriteCondition) : Promise<WriteResult> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (condition === 'new') {
        headers['if-none-match'] = '*';
    } else {
        headers['if-match'] = condition === 'overwrite' ? '*' : `"${condition.version}"`;
    }

    // Sent as it is: the hub keeps credentials as its setting says, Tilez Cloud under each home's key (SI-13).
    const answer = await call(bridge, link, 'PUT', pathOf(name), text, headers);
    if (answer.status === 412) {
        const { version } = JSON.parse(answer.text) as { version?: string };

        return { ok: false, current: version };
    }
    if (answer.status !== 200 && answer.status !== 201) {
        throw errorOf(answer, `Saving "${name}" failed`);
    }

    const { version, id } = JSON.parse(answer.text) as { version: string; id?: unknown };

    return { ok: true, version, ...(typeof id === 'string' ? { id } : {}) };
}

/** Why a delete, a rename or a duplicate was refused (docs/specs/server-admin.md, A-5). */
export type ChangeResult = { ok: true } | { ok: false; why: 'changed' | 'missing' | 'taken' };

function changeResultOf(answer: Answer, doing: string) : ChangeResult {
    switch (answer.status) {
        case 200:
        case 201:
            return { ok: true };
        case 404:
            return { ok: false, why: 'missing' };
        case 409:
            return { ok: false, why: 'taken' };
        case 412:
            return { ok: false, why: 'changed' };
        default:
            throw errorOf(answer, doing);
    }
}

/** Deletes a dashboard from the server if it is still at `version`. */
export async function deleteServerDashboard(bridge: Bridge, link: ServerLink, name: string, version: string) : Promise<ChangeResult> {
    return changeResultOf(await call(bridge, link, 'DELETE', pathOf(name), undefined, { 'if-match': `"${version}"` }), `Deleting "${name}" failed`);
}

/** Gives a dashboard on the server another name, if it is still at `version` and the name is free. */
export async function renameServerDashboard(bridge: Bridge, link: ServerLink, name: string, to: string, version: string) : Promise<ChangeResult> {
    const answer = await call(bridge, link, 'POST', `${pathOf(name)}/rename`, JSON.stringify({ to }), { 'content-type': 'application/json', 'if-match': `"${version}"` });

    return changeResultOf(answer, `Renaming "${name}" failed`);
}

/** Copies a dashboard on the server under a free name, if it is still at `version` (casa-server CS-7). */
export async function duplicateServerDashboard(bridge: Bridge, link: ServerLink, name: string, to: string, version: string) : Promise<ChangeResult> {
    const answer = await call(bridge, link, 'POST', `${pathOf(name)}/duplicate`, JSON.stringify({ to }), { 'content-type': 'application/json', 'if-match': `"${version}"` });

    return changeResultOf(answer, `Duplicating "${name}" failed`);
}

/**
 * Brings a dashboard on the server to the current schema version, if it is still at `version`
 * (server-admin A-12). A dashboard that cannot be migrated is thrown, with the server's issues.
 */
export async function migrateServerDashboard(bridge: Bridge, link: ServerLink, name: string, version: string) : Promise<ChangeResult> {
    return changeResultOf(await call(bridge, link, 'POST', `${pathOf(name)}/migrate`, undefined, { 'if-match': `"${version}"` }), `Migrating "${name}" failed`);
}

/** A browser, an app or a display paired with the server. */
export interface PairedClient {
    id: string;
    name: string;
    /** A display joined a Tilez Hub (displays.md DY-12); its details are the hub's displays' (`listDisplays`). */
    kind: 'browser' | 'app' | 'display';
    /** What it may do (casa-server CS-24): an admin everything, a reader its dashboards. A Tilez Hub has no roles: every device is an admin. */
    role?: 'admin' | 'reader';
    paired: string;
    lastSeen: string;
    /** Whether it is online now, and which of the hub's dashboards it shows (hub-usability.md HB-18); absent from a server that does not know. */
    online?: boolean;
    showing?: string[];
}

/** How a Tilez Hub pairs devices, as its admin sets it (hub-pairing.md HP-6 to HP-9), with the wrong PINs of the last day. */
export interface HubPairing {
    mode: 'open' | 'pin' | 'code';
    pin?: string;
    wrongPins: number;
}

export interface PairedClients {
    clients: PairedClient[];
    self: string | undefined;
    pairing?: HubPairing;
}

/** The paired browsers and apps, which of them this device is, and how the hub pairs them. */
export async function listPairedClients(bridge: Bridge, link: ServerLink) : Promise<PairedClients> {
    const answer = await call(bridge, link, 'GET', '/api/clients');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Listing the paired devices failed');
    }

    return JSON.parse(answer.text) as PairedClients;
}

/** What a hub answers an app's report: the dashboard it shows, as the hub has it now, or that it is gone (HB-4 to HB-7). */
export interface PresenceAnswer {
    id?: string;
    name?: string;
    version?: string;
    gone?: boolean;
}

/**
 * An app's word to its hub of which of the hub's dashboards it shows, if any, with its id where it
 * knows it, or that it went to the background (`away`): hub-usability.md HB-18.
 */
export async function reportPresence(bridge: Bridge, link: ServerLink, report: { dashboard?: string | undefined; id?: string | undefined; away?: boolean }) : Promise<PresenceAnswer> {
    const body = { ...(report.dashboard === undefined ? {} : { dashboard: report.dashboard }), ...(report.id === undefined ? {} : { id: report.id }), ...(report.away ? { away: true } : {}) };
    const answer = await call(bridge, link, 'PUT', '/api/presence', JSON.stringify(body), { 'content-type': 'application/json' });

    if (answer.status !== 200) {
        throw errorOf(answer, 'Telling the hub what this app shows failed');
    }

    try {
        const { id, name, version, gone } = JSON.parse(answer.text) as Record<string, unknown>;

        return {
            ...(typeof id === 'string' ? { id } : {}),
            ...(typeof name === 'string' ? { name } : {}),
            ...(typeof version === 'string' ? { version } : {}),
            ...(gone === true ? { gone } : {}),
        };
    } catch {
        return {};
    }
}

/** Sets how the hub pairs devices: a PIN given, a new one (`newPin`), or the one it has. */
export async function setHubPairing(bridge: Bridge, link: ServerLink, change: { mode: HubPairing['mode']; pin?: string; newPin?: boolean }) : Promise<HubPairing> {
    const answer = await call(bridge, link, 'PUT', '/api/pairing', JSON.stringify(change), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'Changing how devices pair failed');
    }

    return (JSON.parse(answer.text) as { pairing: HubPairing }).pairing;
}

/** Unpairs a browser or an app; the server removes what it kept for it. */
export async function unpairClient(bridge: Bridge, link: ServerLink, id: string) : Promise<void> {
    const answer = await call(bridge, link, 'DELETE', `/api/clients/${encodeURIComponent(id)}`);
    if (answer.status !== 200) {
        throw errorOf(answer, 'Unpairing failed');
    }
}

/** A version's release notes, in a hub release (hub-updates.md HU-9). */
export interface HubReleaseNote {
    version: string;
    items: string[];
}

/** A Tilez Hub's updates, as its admin page shows them (hub-updates.md HU-9). */
export interface HubUpdates {
    enabled: boolean;
    canSwitch: boolean;
    running: { version: string; build: number; source: 'image' | 'downloaded' };
    image: { version: string; build: number; level: number };
    ready?: { build: number; version: string; notes: { hub: HubReleaseNote[]; app: HubReleaseNote[] } };
    channel: 'stable' | 'test';
    lastCheck?: string;
    error?: string;
    newImage?: boolean;
    wentBack?: { build: number; version: string; at: string; why: string };
}

async function hubUpdatesCall(bridge: Bridge, link: ServerLink, method: string, path: string, doing: string, body?: unknown) : Promise<HubUpdates | undefined> {
    const answer = await call(bridge, link, method, path, body === undefined ? undefined : JSON.stringify(body), body === undefined ? {} : { 'content-type': 'application/json' });
    if (answer.status !== 200 && answer.status !== 202) {
        throw errorOf(answer, doing);
    }

    return answer.status === 200 ? (JSON.parse(answer.text) as HubUpdates) : undefined;
}

export const readHubUpdates = async (bridge: Bridge, link: ServerLink) : Promise<HubUpdates> => (await hubUpdatesCall(bridge, link, 'GET', '/api/hub/updates', 'Reading the updates failed'))!;

export const checkHubUpdates = async (bridge: Bridge, link: ServerLink) : Promise<HubUpdates> => (await hubUpdatesCall(bridge, link, 'POST', '/api/hub/updates/check', 'Checking for an update failed'))!;

export const setHubUpdateChannel = async (bridge: Bridge, link: ServerLink, channel: 'stable' | 'test') : Promise<HubUpdates> => (await hubUpdatesCall(bridge, link, 'PUT', '/api/hub/updates/channel', 'Changing the channel failed', { channel }))!;

/** How a logged value is doing on a Tilez Hub (data-logging.md DL-8). */
export interface LoggedValueStatus {
    signature: string;
    name: string;
    /** The hub's connection it is read through. */
    connection: string;
    status: 'waiting' | 'ok' | 'stale' | 'failing' | 'off' | 'not a number';
    failure?: string;
    /** The last value read, and when (ms). */
    last?: { value: number; at: number };
    /** The dashboard tile it was added from. */
    from?: { dashboard: string; tile: string; source: string };
    /** The source's options, as its driver takes them. */
    options: Record<string, unknown>;
    unit?: string;
    transform?: string;
    /** The dashboards of the hub with a tile that shows it. */
    usedBy: string[];
}

/** One of a hub's logging connections, its configuration with credentials (the admin page's only). */
export interface LoggedConnectionSettings {
    id: string;
    driver: string;
    config: Record<string, unknown>;
    from?: { dashboard: string; connection: string };
    /** It follows its dashboard's connection, taking its settings when that dashboard is saved (hub-usability.md HB-19). */
    following?: boolean;
    /** Data logging's own since its dashboard was deleted, or it was taken out of it (HB-22). */
    kept?: { since: string; why: 'deleted' | 'removed' };
    /** A receiving connection's last push, its fields as they came, and the pushes refused (data-logging.md DL-13 to DL-15). */
    push?: { last?: { at: number; fields: Record<string, string> }; refused?: { count: number; last: { at: number; reason: string } } };
}

/** A connection of a dashboard the hub keeps, to copy for logging. */
export interface HubDashboardConnection {
    dashboard: string;
    connection: string;
    driver: string;
    /** The logging connection that reads the same system, if one does. */
    logged?: string;
}

/** An InfluxDB a hub writes its logged values to (data-logging.md DL-19), with its credentials (the admin page's only). */
export interface HubInfluxTarget {
    id: string;
    version: 1 | 2;
    url: string;
    database?: string;
    username?: string;
    password?: string;
    org?: string;
    bucket?: string;
    token?: string;
    off?: true;
}

/** How writing to an InfluxDB is doing (DL-20). */
export interface HubInfluxStatus {
    waiting: number;
    oldest?: number;
    lastWritten?: number;
    error?: string;
    dropped: number;
}

/** What a Tilez Hub logs (data-logging.md DL-8, DL-23). */
export interface HubLogging {
    keep: { rawDays: number; rollupDays: number };
    connections: LoggedConnectionSettings[];
    values: LoggedValueStatus[];
    dashboardConnections: HubDashboardConnection[];
    /** The history's size on disk. */
    historyBytes?: number;
    influx: (HubInfluxTarget & { status?: HubInfluxStatus })[];
    /** The port pushing devices send to (DL-13). */
    pushPort?: number;
}

/** A change to what a hub logs (the hub's `logging_edits.ts`). */
export type HubLoggingChange =
    | { kind: 'settings'; keep?: { rawDays?: number; rollupDays?: number } }
    | { kind: 'keepConnection'; id: string; driver: string; config: Record<string, unknown>; previous?: string }
    | { kind: 'copyConnection'; dashboard: string; connection: string }
    /** A connection of Data logging's own pointed at a dashboard's connection, which it follows from then on (hub-usability.md HB-22). */
    | { kind: 'followConnection'; id: string; dashboard: string; connection: string }
    | { kind: 'removeConnection'; id: string }
    | { kind: 'addValues'; connection: string; values: { options: Record<string, unknown>; name: string; unit?: string }[] }
    | { kind: 'changeValue'; signature: string; name?: string; unit?: string | null; transform?: string | null; off?: boolean }
    | { kind: 'removeValue'; signature: string }
    | { kind: 'keepInflux'; target: HubInfluxTarget; previous?: string }
    | { kind: 'removeInflux'; id: string };

/** Tries an InfluxDB from the hub, which writes to it, without writing anything. */
export async function testHubInflux(bridge: Bridge, link: ServerLink, target: HubInfluxTarget) : Promise<{ ok: true; detail: string } | { ok: false; reason: string }> {
    const answer = await call(bridge, link, 'POST', '/api/hub/logging/influx/test', JSON.stringify({ target }), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'The test did not run');
    }

    return JSON.parse(answer.text) as { ok: true; detail: string } | { ok: false; reason: string };
}

/** Makes a change; the hub answers with what it logs now, or why the change was refused. */
export async function changeHubLogging(bridge: Bridge, link: ServerLink, change: HubLoggingChange) : Promise<HubLogging> {
    const answer = await call(bridge, link, 'POST', '/api/hub/logging/change', JSON.stringify(change), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'The change was not made');
    }

    return JSON.parse(answer.text) as HubLogging;
}

export async function readHubLogging(bridge: Bridge, link: ServerLink) : Promise<HubLogging> {
    const answer = await call(bridge, link, 'GET', '/api/hub/logging', undefined, {});
    if (answer.status !== 200) {
        throw errorOf(answer, 'Reading what the hub logs failed');
    }

    return JSON.parse(answer.text) as HubLogging;
}

/**
 * The signatures of the values the hub logs (data-logging DL-26), as any paired device may read them;
 * undefined where the server logs nothing (a Pico store, a hub with logging off: no such route).
 */
export async function readLoggedSignatures(bridge: Bridge, link: ServerLink) : Promise<Set<string> | undefined> {
    const answer = await call(bridge, link, 'GET', '/api/hub/history/values', undefined, {});
    if (answer.status === 404) {
        return undefined;
    }
    if (answer.status !== 200) {
        throw errorOf(answer, 'Reading what the hub logs failed');
    }

    const parsed = JSON.parse(answer.text) as { values?: { signature?: unknown }[] };

    return new Set((parsed.values ?? []).map((value) => value.signature).filter((signature): signature is string => typeof signature === 'string'));
}

/** A tile's source, for the hub to log (data-logging DL-27): its dashboard's connection as the dashboard has it. */
export interface SourceToLog {
    dashboard: string;
    connection: { name: string; driver: string; config: Record<string, unknown> };
    options: Record<string, unknown>;
    /** The tile's title; without one, the hub names the value. */
    name?: string;
    tile?: string;
    source?: string;
}

/** Asks the hub to log a tile's source (DL-27, DL-30): its signature there. */
export async function logOnHub(bridge: Bridge, link: ServerLink, source: SourceToLog) : Promise<string> {
    const answer = await call(bridge, link, 'POST', '/api/hub/logging/source', JSON.stringify(source), { 'content-type': 'application/json' });
    if (answer.status !== 200) {
        throw errorOf(answer, 'The hub did not start logging it');
    }

    return (JSON.parse(answer.text) as { signature: string }).signature;
}

/** Installs the ready update: the hub switches to it (HU-8), and this page loses it for a few seconds. */
export async function installHubUpdate(bridge: Bridge, link: ServerLink) : Promise<void> {
    await hubUpdatesCall(bridge, link, 'POST', '/api/hub/updates/install', 'Installing the update failed');
}

/** Back to the image's own version (HU-8). */
export async function useHubImageVersion(bridge: Bridge, link: ServerLink) : Promise<void> {
    await hubUpdatesCall(bridge, link, 'POST', '/api/hub/updates/image', "Going back to the image's version failed");
}

/** A display that joined a Tilez Hub (displays.md DY-14): what it said of itself, and the dashboard chosen for it. */
export interface JoinedDisplay {
    id: string;
    name: string;
    online: boolean;
    board?: string;
    firmware?: string;
    width?: number;
    height?: number;
    /** The id of the hub's dashboard it shows, chosen on the admin page (DY-13); none yet. */
    dashboard?: string;
}

/** A display that asks to join, showing this code, until the admin page allows it (DY-12). */
export interface DisplayRequest {
    code: string;
    board: string;
    firmware: string;
    id: string;
    since: string;
}

/** A Tilez Hub's displays, and those that ask to join; none from a hub before displays. */
export async function listDisplays(bridge: Bridge, link: ServerLink) : Promise<{ displays: JoinedDisplay[]; requests: DisplayRequest[] }> {
    const answer = await call(bridge, link, 'GET', '/api/displays');

    if (answer.status === 404) {
        return { displays: [], requests: [] };
    }

    if (answer.status !== 200) {
        throw errorOf(answer, 'Listing the displays failed');
    }

    return JSON.parse(answer.text) as { displays: JoinedDisplay[]; requests: DisplayRequest[] };
}

/** Lets in the display that shows `code` (DY-12). */
export async function allowDisplay(bridge: Bridge, link: ServerLink, code: string) : Promise<void> {
    const answer = await call(bridge, link, 'POST', `/api/displays/requests/${encodeURIComponent(code)}`);

    if (answer.status !== 200) {
        throw errorOf(answer, 'Letting the display in failed');
    }
}

/** The hub's dashboard a display shows, by its id, or none (DY-13). */
export async function setDisplayDashboard(bridge: Bridge, link: ServerLink, id: string, dashboard: string | undefined) : Promise<void> {
    const answer = await call(bridge, link, 'PUT', `/api/displays/dashboard/${encodeURIComponent(id)}`, JSON.stringify({ dashboard: dashboard ?? null }), { 'content-type': 'application/json' });

    if (answer.status !== 200) {
        throw errorOf(answer, 'Changing the display\'s dashboard failed');
    }
}

/** A one-time code that pairs another browser or app, and when it stops working. */
export async function makePairingCode(bridge: Bridge, link: ServerLink) : Promise<{ code: string; expires: string }> {
    const answer = await call(bridge, link, 'POST', '/api/codes');
    if (answer.status !== 200) {
        throw errorOf(answer, 'Making a pairing code failed');
    }

    return JSON.parse(answer.text) as { code: string; expires: string };
}

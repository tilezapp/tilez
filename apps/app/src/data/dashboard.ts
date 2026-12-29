import { readAllBytes, type Bridge } from '@tilez/bridge';
import { parseDashboard, SCHEMA_VERSION, writeDashboard, type Dashboard, type DashboardTemplate, type TileOrigin } from '@tilez/model';
import { isServerPage, listServerDashboards, readServerDashboard, serverLink, writeServerDashboard, type ServerStore, type WriteCondition } from './casa_server.ts';
import { findDeviceDashboard, freeDeviceName, readDeviceDashboard, writeDeviceDashboard } from './device_store.ts';
import { dashboardBySlug, dashboardSlug, tabDashboard, tabStoragePrefix } from './tab_dashboard.ts';
import type { HubWord } from '../bridge/server_transport.ts';

// The dashboard this device shows: a cached copy in the app's storage, and where it comes from, a
// dashboard in one of the stores (docs/specs/settings.md): this device, the Tilez Hub, or a web
// address. The app starts from the copy; a reload reads the store again and replaces the copy only
// with a file that validates, so a store that fails or serves a broken file leaves the dashboard as
// it was. One from the hub or Tilez Cloud is followed there, by its id (`changeOnServer`,
// hub-usability.md HB-1 to HB-7). A browser keeps no copy of the hub's dashboards (HB-8): it is
// served by the hub, and loads them from it, by their reference; each page keeps the one it shows in
// memory only. The copy and the source's settings hold credentials (decision §12): neither is logged.

/** The cached copy, relative to the storage root (where C2 kept the dashboard). */
export const DASHBOARD_PATH = 'dashboard.json';
/** Where the dashboard comes from. */
export const SOURCE_PATH = 'dashboard-source.json';

// A browser tab at /dash/<name> keeps its own copy and source, under a prefix (tab_dashboard.ts).
const cachePath = () : string => `${tabStoragePrefix()}${DASHBOARD_PATH}`;
const sourcePath = () : string => `${tabStoragePrefix()}${SOURCE_PATH}`;

const FETCH_TIMEOUT_MS = 15_000;

/**
 * A dashboard kept on this device, by name; one the Tilez Hub keeps, by name, with the version
 * this device has, which Save writes back (none yet: made here, not saved there); or the one at a
 * web address, fetched with an `Authorization` header if the server wants one, which is read-only.
 * Cloud stores, later, add kinds here.
 */
export type DashboardSource =
    | { kind: 'device'; name: string }
    | { kind: 'casa'; name: string; version?: string | undefined; id?: string | undefined }
    | { kind: 'cloud'; name: string; version?: string | undefined; id?: string | undefined }
    | { kind: 'url'; url: string; authorization?: string };

/** Where a server store's dashboards are, for the user. */
export const SERVER_NAMES: Readonly<Record<ServerStore, string>> = { casa: 'the Tilez Hub', cloud: 'Tilez Cloud' };

export class DashboardError extends Error {
    override name = 'DashboardError';
    readonly issues: readonly string[];

    constructor(message: string, issues: readonly string[] = [], options?: ErrorOptions) {
        super(message, options);
        this.issues = issues;
    }
}

/** The dashboard a device refers to is no longer where it was kept (hub-usability.md HB-7). */
export class DashboardDeletedError extends DashboardError {
    override name = 'DashboardDeletedError';
    readonly dashboard: string;
    readonly store: ServerStore;

    constructor(dashboard: string, store: ServerStore) {
        super(`"${dashboard}" was deleted ${store === 'cloud' ? 'in Tilez Cloud' : 'on the hub'}.`);
        this.dashboard = dashboard;
        this.store = store;
    }
}

export function parseOrThrow(text: string, where: string) : Dashboard {
    const result = parseDashboard(text);
    if (!result.ok) {
        throw new DashboardError(`The dashboard ${where} is not valid.`, result.issues);
    }

    return result.dashboard;
}

/** Why a web address cannot be a source, or undefined when it can. */
export function checkSourceUrl(url: string) : string | undefined {
    let parsed: URL;
    try {
        parsed = new URL(url.trim());
    } catch {
        return 'This is not a web address.';
    }

    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? undefined : 'The address must start with http:// or https://.';
}

/** A web address whose traffic anyone on the network path can read: the file holds passwords and tokens. */
export function isUnencryptedUrl(url: string) : boolean {
    return url.trim().toLowerCase().startsWith('http:');
}

/** Where the dashboard comes from, for the user; never the authorization. */
export function describeSource(source: DashboardSource) : string {
    switch (source.kind) {
        case 'device':
            return `"${source.name}" on this device`;
        case 'casa':
        case 'cloud':
            return `"${source.name}" on ${SERVER_NAMES[source.kind]}`;
        case 'url':
            return source.url;
    }
}

/** The cached copy; undefined when there is none. Throws `DashboardError` when it does not validate. */
export async function readCachedDashboard(bridge: Bridge) : Promise<Dashboard | undefined> {
    const text = await readCachedDashboardText(bridge);

    return text === undefined ? undefined : parseOrThrow(text, 'in storage');
}

/**
 * The text of the dashboard each page shows, by its bridge: a browser's only copy of a dashboard of
 * the hub (HB-8), and an app's beside the one it keeps in its storage.
 */
const shownTexts = new WeakMap<Bridge, string>();

/** A browser keeps no copy of the hub's dashboards (HB-8); an app keeps one of each, to start without the hub. */
const keepsCopy = (source: DashboardSource) : boolean => !isServerPage() || source.kind !== 'casa';

/** The shown dashboard's file as text, which Save writes the edits into (`writeDashboard`). */
export async function readCachedDashboardText(bridge: Bridge) : Promise<string | undefined> {
    const shown = shownTexts.get(bridge);

    if (shown !== undefined) {
        return shown;
    }

    const stored = await bridge.storage.read(cachePath());

    if (!stored) {
        return undefined;
    }

    const text = new TextDecoder().decode(stored);

    shownTexts.set(bridge, text);

    return text;
}

/** What `SOURCE_PATH` held before the stores (Phase 3 E3b): a file read once, or a dashboard made here. */
type LegacySource = { kind: 'file'; name: string } | { kind: 'local' };

function parseSource(value: unknown) : DashboardSource | LegacySource | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }

    const candidate = value as Record<string, unknown>;
    switch (candidate.kind) {
        case 'device':
        case 'file':
            return typeof candidate.name === 'string' ? (candidate as DashboardSource | LegacySource) : undefined;
        case 'casa':
        case 'cloud':
            return typeof candidate.name === 'string' && (candidate.version === undefined || typeof candidate.version === 'string') && (candidate.id === undefined || typeof candidate.id === 'string')
                ? (candidate as DashboardSource)
                : undefined;
        case 'url':
            return typeof candidate.url === 'string' ? (candidate as DashboardSource) : undefined;
        case 'local':
            return { kind: 'local' };
        default:
            return undefined;
    }
}

async function readStoredSource(bridge: Bridge, path = sourcePath()) : Promise<DashboardSource | LegacySource | undefined> {
    const stored = await bridge.storage.read(path);
    if (!stored) {
        return undefined;
    }

    try {
        return parseSource(JSON.parse(new TextDecoder().decode(stored)));
    } catch {
        return undefined;
    }
}

/**
 * Each page's own source, as it last read or wrote it, by its bridge. Two tabs at the same address
 * share their storage (tab_dashboard.ts), so the version a page shows and edits is kept here: a save
 * in the other tab does not make this one look current, and its Save still asks (hub-usability.md
 * HB-3, settings S-5).
 */
const ownSources = new WeakMap<Bridge, DashboardSource>();

async function writeSource(bridge: Bridge, source: DashboardSource) : Promise<void> {
    await bridge.storage.write(sourcePath(), new TextEncoder().encode(`${JSON.stringify(source, null, 2)}\n`));
    ownSources.set(bridge, source);
}

/** Where the shown dashboard comes from; undefined when there is no dashboard yet. */
export async function readSource(bridge: Bridge) : Promise<DashboardSource | undefined> {
    const own = ownSources.get(bridge);

    if (own) {
        return own;
    }

    const stored = await readStoredSource(bridge);
    const source = stored?.kind === 'file' || stored?.kind === 'local' ? undefined : stored;

    if (source) {
        ownSources.set(bridge, source);
    }

    return source;
}

/**
 * A browser on a Tilez Hub: its **default dashboard**, the one /dash loads (the owner, 2026-11-06),
 * chosen in that browser. It is the browser's own copy and source,
 * without a tab's prefix (tab_dashboard.ts), whatever tab asks. Undefined: none yet.
 */
export async function readBrowserDefault(bridge: Bridge) : Promise<BrowserDefault | undefined> {
    const source = await readStoredSource(bridge, SOURCE_PATH);

    return source?.kind === 'casa' ? { name: source.name, ...(source.id === undefined ? {} : { id: source.id }) } : undefined;
}

/** A dashboard of the hub, by name, with its id where it is known (hub-usability.md HB-5). */
export interface BrowserDefault {
    name: string;
    id?: string | undefined;
}

/** Whether a dashboard of the hub is the browser's default: by its id where both have one, as it outlives a rename (HB-6); else by name. */
export function isBrowserDefault(entry: BrowserDefault, chosen: BrowserDefault | undefined) : boolean {
    if (!chosen) {
        return false;
    }

    return entry.id !== undefined && chosen.id !== undefined ? entry.id === chosen.id : entry.name === chosen.name;
}

/** Makes a dashboard of the hub the browser's default: /dash loads it from now on. Nothing shown changes. */
export async function setBrowserDefault(bridge: Bridge, name: string) : Promise<void> {
    const { text, version, id } = await readServerDashboard(bridge, await linkOf(bridge, 'casa'), name);

    // A reference only: the browser loads it from the hub when /dash opens (HB-8).
    parseOrThrow(text, `"${name}"`);
    await bridge.storage.write(SOURCE_PATH, new TextEncoder().encode(`${JSON.stringify({ kind: 'casa', name, version, id } satisfies DashboardSource, null, 2)}\n`));
}

/** A name for a dashboard from a file or an address: its last part without `.json`, or `fallback`. */
export function suggestedName(fromName: string | undefined, fallback = 'Dashboard') : string {
    const base = (fromName ?? '')
        .split('/')
        .filter((part) => part !== '')
        .at(-1)
        ?.replace(/\.json$/i, '')
        .replace(/[^A-Za-z0-9 ._-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    return base && /^[A-Za-z0-9]/.test(base) ? base.slice(0, 64).trim() : fallback;
}

/**
 * Before the stores, a device kept one dashboard: from a file, made here, or with no source at all
 * (set up before Phase 1 C5b). That copy becomes a dashboard on this device, under a name, so that
 * nothing a user had is lost. Does nothing when there is nothing to move.
 */
export async function moveLegacyDashboard(bridge: Bridge) : Promise<void> {
    const source = await readStoredSource(bridge);
    if (source && source.kind !== 'file' && source.kind !== 'local') {
        return;
    }

    const stored = await bridge.storage.read(cachePath());
    if (!stored) {
        return;
    }

    const name = await freeDeviceName(bridge, source?.kind === 'file' ? suggestedName(source.name, 'My dashboard') : 'My dashboard');
    await writeDeviceDashboard(bridge, name, new TextDecoder().decode(stored));
    await writeSource(bridge, { kind: 'device', name });
}

/** The dashboard's text from a web address, through the bridge. */
export async function fetchFromUrl(bridge: Bridge, address: { url: string; authorization?: string | undefined }) : Promise<string> {
    const problem = checkSourceUrl(address.url);
    if (problem) {
        throw new DashboardError(problem);
    }

    const response = await bridge.net.http.request({
        method: 'GET',
        // As the browser parsed it: `http:/host`, which the browser accepts, becomes `http://host/`
        // for every bridge host.
        url: new URL(address.url.trim()).href,
        headers: address.authorization ? { authorization: address.authorization } : {},
        timeoutMs: FETCH_TIMEOUT_MS,
    });
    const body = await readAllBytes(response.body);
    if (response.status !== 200) {
        throw new DashboardError(`${address.url} answered ${response.status}.`);
    }

    return new TextDecoder().decode(body);
}

/**
 * Takes a dashboard file as the one this device shows: validates it, then keeps it as the shown
 * copy, stored where the device keeps one (`keepsCopy`), and `source` as where it came from. Nothing
 * is kept when it does not validate.
 */
export async function adoptDashboard(bridge: Bridge, text: string, source: DashboardSource) : Promise<Dashboard> {
    const dashboard = parseOrThrow(text, `from ${describeSource(source)}`);

    shownTexts.set(bridge, text);

    // Stored as it came, so that the stored file is the one that was validated.
    if (keepsCopy(source)) {
        await bridge.storage.write(cachePath(), new TextEncoder().encode(text));
    } else {
        await bridge.storage.remove(cachePath()).catch(() => undefined);
    }

    await writeSource(bridge, source);

    return dashboard;
}

/** Fetches the dashboard from a web address and shows it. */
export async function loadFromUrl(bridge: Bridge, source: Extract<DashboardSource, { kind: 'url' }>) : Promise<Dashboard> {
    return adoptDashboard(bridge, await fetchFromUrl(bridge, source), source);
}

/** The link to a server store; throws when this device is not paired with it. */
async function linkOf(bridge: Bridge, store: ServerStore) : Promise<NonNullable<Awaited<ReturnType<typeof serverLink>>>> {
    const link = await serverLink(bridge, store);
    if (!link) {
        throw new DashboardError(`This device is not paired with ${SERVER_NAMES[store]}: pair it in the settings.`);
    }

    return link;
}

/** Loads a dashboard the Tilez Hub, or Tilez Cloud, keeps, by name, and shows it with its version. */
export async function loadFromServer(bridge: Bridge, name: string, store: ServerStore = 'casa') : Promise<Dashboard> {
    const { text, version, id } = await readServerDashboard(bridge, await linkOf(bridge, store), name);

    return adoptDashboard(bridge, text, { kind: store, name, version, ...(id === undefined ? {} : { id }) });
}

/** Loads a dashboard kept on this device and shows it. */
export async function loadFromDevice(bridge: Bridge, name: string) : Promise<Dashboard> {
    const text = await readDeviceDashboard(bridge, name);
    if (text === undefined) {
        throw new DashboardError(`There is no dashboard called "${name}" on this device.`);
    }

    return adoptDashboard(bridge, text, { kind: 'device', name });
}

/** Reads the dashboard again from where it comes from, and shows it. */
export async function loadSource(bridge: Bridge, source: DashboardSource) : Promise<Dashboard> {
    switch (source.kind) {
        case 'device':
            return loadFromDevice(bridge, source.name);
        case 'casa':
        case 'cloud':
            if (source.version === undefined) {
                throw new DashboardError(`"${source.name}" has not been saved on ${SERVER_NAMES[source.kind]} yet.`);
            }

            return loadByReference(bridge, source);
        case 'url':
            return loadFromUrl(bridge, source);
    }
}

/**
 * The dashboard the app starts with: the cached copy; without one, it is loaded from its source
 * once (a copy can be lost while its source is kept). Undefined when there is neither, which is a
 * first start. Throws when the copy does not validate or the source fails.
 */
export async function startingDashboard(bridge: Bridge) : Promise<Dashboard | undefined> {
    const tab = tabDashboard();
    if (tab !== undefined) {
        return startingTabDashboard(bridge, tab);
    }

    await moveLegacyDashboard(bridge);

    // A browser's dashboard of the hub is loaded from the hub, which served the page (HB-8).
    const referred = await readSource(bridge);

    if (referred && !keepsCopy(referred)) {
        return loadSource(bridge, referred);
    }

    const cached = await readStoredCopy(bridge);
    if (cached) {
        return cached;
    }

    const source = await readSource(bridge);

    return source ? loadSource(bridge, source) : undefined;
}

/** The copy kept in storage, which a start begins from: the shown one from then on. */
async function readStoredCopy(bridge: Bridge) : Promise<Dashboard | undefined> {
    const stored = await bridge.storage.read(cachePath());

    if (!stored) {
        return undefined;
    }

    const text = new TextDecoder().decode(stored);
    const dashboard = parseOrThrow(text, 'in storage');

    shownTexts.set(bridge, text);

    return dashboard;
}

/**
 * A tab's dashboard, named in its path (/dash/<name>): the one it refers to when that is the
 * dashboard the path names, or one it named before a rename (by its id, HB-6), loaded from the hub
 * (HB-8); else the hub's, by the exact name or its slug. Throws when the hub has none.
 */
async function startingTabDashboard(bridge: Bridge, slug: string) : Promise<Dashboard> {
    const source = await readSource(bridge);

    if (source?.kind === 'casa' && source.version !== undefined && (dashboardSlug(source.name) === slug || source.id !== undefined)) {
        return loadByReference(bridge, source);
    }

    const link = await serverLink(bridge);
    const name = link ? dashboardBySlug(slug, (await listServerDashboards(bridge, link)).map((entry) => entry.name)) : undefined;
    if (name === undefined) {
        throw new DashboardError(`This Tilez Hub has no dashboard called "${slug}".`);
    }

    return loadFromServer(bridge, name);
}

type ServerSource = Extract<DashboardSource, { kind: ServerStore }>;

/**
 * A dashboard of the hub or Tilez Cloud, by its reference: its id where it has one, which outlives a
 * rename, else its name (HB-5, HB-8). Throws `DashboardDeletedError` when neither finds it there, where
 * the store gives ids.
 */
async function loadByReference(bridge: Bridge, source: ServerSource) : Promise<Dashboard> {
    if (source.id === undefined) {
        return loadFromServer(bridge, source.name, source.kind);
    }

    const entries = await listServerDashboards(bridge, await linkOf(bridge, source.kind));
    const entry = entries.find((other) => other.id === source.id) ?? entries.find((other) => other.name === source.name);

    if (!entry) {
        throw new DashboardDeletedError(source.name, source.kind);
    }

    return loadFromServer(bridge, entry.name, source.kind);
}

/** What became of the shown dashboard where it is kept: a newer version, another name, or deleted. */
export type ServerChange =
    | { kind: 'newer'; source: ServerSource }
    | { kind: 'renamed'; source: ServerSource; to: string }
    | { kind: 'deleted'; source: ServerSource };

/**
 * What became of the shown dashboard on the Tilez Hub or in Tilez Cloud (hub-usability.md HB-1,
 * HB-5 to HB-7, QHB-2); undefined when nothing did, or it comes from elsewhere or was not saved there
 * yet. It is found by its id, else by its name, and learns its id when it did not know it; the hub's
 * word of a new version of one of its dashboards saves asking. It is deleted only where the store
 * gives ids: from one without (older than ids), a renamed dashboard would look deleted.
 */
export async function changeOnServer(bridge: Bridge, word?: HubWord) : Promise<ServerChange | undefined> {
    const source = await readSource(bridge);

    if ((source?.kind !== 'casa' && source?.kind !== 'cloud') || source.version === undefined) {
        return undefined;
    }

    if (word) {
        const isOurs = source.kind === 'casa'
            && ((word.id !== undefined && word.id === source.id) || word.dashboard === source.name || (word.type === 'renamed' && word.from === source.name));

        if (!isOurs) {
            return undefined;
        }

        if (word.type === 'changed' && word.dashboard === source.name) {
            return word.version === source.version ? undefined : { kind: 'newer', source };
        }
    }

    const entries = await listServerDashboards(bridge, await linkOf(bridge, source.kind));
    const byId = source.id !== undefined ? entries.find((entry) => entry.id === source.id) : undefined;
    const entry = byId ?? entries.find((entry) => entry.name === source.name);

    if (!entry) {
        const hasIds = source.id !== undefined || entries.some((other) => other.id !== undefined);

        return hasIds ? { kind: 'deleted', source } : undefined;
    }

    let known: ServerSource = source;

    if (entry.id !== undefined && entry.id !== source.id) {
        known = { ...source, id: entry.id };
        await writeSource(bridge, known);
    }

    if (entry.name !== source.name) {
        return { kind: 'renamed', source: known, to: entry.name };
    }

    return entry.version === source.version ? undefined : { kind: 'newer', source: known };
}

/** Loads the dashboard again from its source; a source that fails leaves the cached copy as it was. */
export async function reloadDashboard(bridge: Bridge) : Promise<Dashboard> {
    const source = await readSource(bridge);
    if (!source) {
        throw new DashboardError('This device has no dashboard yet: choose or make one in the settings.');
    }

    return loadSource(bridge, source);
}

/** After the dashboard this device shows was renamed in its store: its source follows. */
export async function followRename(bridge: Bridge, kind: 'device' | ServerStore, from: string, to: string) : Promise<void> {
    const source = await readSource(bridge);
    if (source?.kind !== kind || source.name !== from) {
        return;
    }

    await writeSource(bridge, { ...source, name: to });
}

/**
 * Where Save puts the edited dashboard: on this device or the Tilez Hub, under a name. `isNew`:
 * only if no dashboard has that name there ("Save as", a dashboard from a web address).
 */
export type SaveTarget = { kind: 'device'; name: string; isNew: boolean } | { kind: 'server'; store: ServerStore; name: string; condition: WriteCondition };

export type SaveOutcome =
    | { status: 'saved'; dashboard: Dashboard }
    | { status: 'name taken' }
    | { status: 'changed elsewhere'; current: string | undefined };

/**
 * Saves a dashboard changed in edit mode: the stored file with the edits applied (`writeDashboard`;
 * `origins` for tiles the file does not have), so that what the file says otherwise stays as it
 * was. In the store first: on the server, a dashboard changed there since this device loaded it is
 * not overwritten unless the caller asks (S-5), and nothing is written then. Then the device's
 * cached copy, and the source. Throws, and leaves everything as it was, when the result does not
 * validate or the store fails.
 */
export async function saveDashboard(bridge: Bridge, edited: Dashboard, origins: ReadonlyMap<string, TileOrigin>, target: SaveTarget) : Promise<SaveOutcome> {
    const stored = await readCachedDashboardText(bridge);
    if (stored === undefined) {
        throw new DashboardError('There is no stored dashboard to save the changes into.');
    }

    let text: string;
    try {
        text = writeDashboard(stored, edited, origins);
    } catch (error) {
        throw new DashboardError(error instanceof Error ? error.message : String(error), [], { cause: error });
    }

    if (target.kind === 'device') {
        if (target.isNew && (await findDeviceDashboard(bridge, target.name)) !== undefined) {
            return { status: 'name taken' };
        }

        parseOrThrow(text, 'as saved');
        await writeDeviceDashboard(bridge, target.name, text);

        return { status: 'saved', dashboard: await adoptDashboard(bridge, text, { kind: 'device', name: target.name }) };
    }

    const written = await writeServerDashboard(bridge, await linkOf(bridge, target.store), target.name, text, target.condition);
    if (!written.ok) {
        return target.condition === 'new' ? { status: 'name taken' } : { status: 'changed elsewhere', current: written.current };
    }

    return { status: 'saved', dashboard: await adoptDashboard(bridge, text, { kind: target.store, name: target.name, version: written.version, ...(written.id === undefined ? {} : { id: written.id }) }) };
}

/**
 * A new, empty dashboard (requirements D-1 to D-3, settings DB-3): the grid the user chose and one
 * screen, "Main", kept at once in `store` under `name`, and shown. Throws when the name is taken.
 * With a template, its look (style-templates spec SY-8): its background, spacing and tile styles.
 */
export async function createDashboard(bridge: Bridge, grid: { columns: number; rows?: number | undefined }, store: 'device' | ServerStore, name: string, template?: DashboardTemplate) : Promise<Dashboard> {
    const file = {
        schemaVersion: SCHEMA_VERSION,
        grid: { ...(grid.rows === undefined ? { columns: grid.columns } : { columns: grid.columns, rows: grid.rows }), ...template?.grid },
        ...(template?.background === undefined ? {} : { background: template.background }),
        ...(template?.tileStyles === undefined ? {} : { tileStyles: template.tileStyles }),
        connections: {},
        screens: [{ name: 'Main', icon: 'house', tiles: [] }],
    };
    const text = `${JSON.stringify(file, null, 2)}\n`;

    return keepNewDashboard(bridge, text, store, name);
}

/** Keeps `text` in `store` as a new dashboard called `name`, and shows it. Throws when the name is taken. */
export async function keepNewDashboard(bridge: Bridge, text: string, store: 'device' | ServerStore, name: string) : Promise<Dashboard> {
    parseOrThrow(text, `"${name}"`);
    if (store === 'device') {
        if ((await findDeviceDashboard(bridge, name)) !== undefined) {
            throw new DashboardError(`This device has a dashboard called "${name}" already: choose another name.`);
        }

        await writeDeviceDashboard(bridge, name, text);

        return adoptDashboard(bridge, text, { kind: 'device', name });
    }

    const written = await writeServerDashboard(bridge, await linkOf(bridge, store), name, text, 'new');
    if (!written.ok) {
        throw new DashboardError(`${SERVER_NAMES[store].replace(/^the/, 'The')} has a dashboard called "${name}" already: choose another name.`);
    }

    return adoptDashboard(bridge, text, { kind: store, name, version: written.version, ...(written.id === undefined ? {} : { id: written.id }) });
}

// The dashboard app shows what the settings choose without being reloaded (settings UI-2): the
// settings announce a dashboard they loaded, and the dashboard app takes it.
const shown = new EventTarget();

export function announceDashboard(dashboard: Dashboard) : void {
    shown.dispatchEvent(new CustomEvent('dashboard', { detail: dashboard }));
}

export function onDashboardAnnounced(listener: (dashboard: Dashboard) => void) : () => void {
    const handle = (event: Event) : void => listener((event as CustomEvent<Dashboard>).detail);
    shown.addEventListener('dashboard', handle);

    return () => shown.removeEventListener('dashboard', handle);
}

/** Asks the dashboard app to read the dashboard shown again (the settings' Reload, DB-8). */
export function requestReload() : void {
    shown.dispatchEvent(new Event('reload'));
}

export function onReloadRequested(listener: () => void) : () => void {
    shown.addEventListener('reload', listener);

    return () => shown.removeEventListener('reload', listener);
}

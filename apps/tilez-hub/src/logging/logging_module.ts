import type { Choice, DataSource, PushAnswer, PushRequest } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { connectionSignatureOf, signatureOf } from '@tilez/drivers/signature';
import { parseDashboard, tilesOf, type Dashboard } from '@tilez/model';
import type { DriverEvents, DriverLink } from '@tilez/runtime';
import { transformValue } from '@tilez/layout';
import { createRateLimit, readJson, sendJson, type DashboardChange, type DashboardStore, type RequestContext, type ServiceModule } from '@tilez/server-core';
import { quietLog } from '@tilez/util';
import type { History } from './history.ts';
import { startLogger, type Logger, type ValueStatus } from './logger.ts';
import { isNamedAfterTileId } from './value_names.ts';
import { parseDashboardSource, withSource, withValuesNow, type DashboardSource } from './dashboard_values.ts';
import { connectionsOf, followAtStart, followDeleted, followRenamed, followSaved, type DashboardConnections } from './follow_dashboards.ts';
import { parseHistoryQuestion } from './history_query.ts';
import { testInflux, type InfluxSink, type InfluxStatus, type InfluxTarget } from './influx.ts';
import { applyChange, parseChange, readsDiffer, tagsOf, withCopiedConnection, withFollowedConnection, type Edited, type LoggingChange } from './logging_edits.ts';
import type { LoggedConnection, LoggedValue, LoggingConfig, LoggingStore } from './logging_store.ts';
import { isPushSecret, isReceiving, splitPushUrl } from './push.ts';

// Data logging on the Tilez Hub (docs/specs/data-logging.md): the logger, configured by logging.json,
// whose values the admin adds (a dashboard's are no longer added by themselves: issue #49); the
// history written once a minute and rolled up every 5 minutes (DL-18). The admin page reads how each
// value is doing (DL-8), and sets logging up (DL-23): one change at a time, each on the configuration
// the one before left, as the dashboards' saves are.

const FLUSH_MS = 60_000;
const MAINTAIN_MS = 5 * 60_000;
/** A push's body at most: a station's is under a kilobyte. */
const MAX_PUSH_BYTES = 64 * 1024;
/** Pushes a device may make a minute: a station pushes every 16 seconds at the most. */
const PUSHES_A_MINUTE = 30;

/** CASA_LOGGING (on | off, default on): a hub that logs nothing, and reads nothing for it. */
export function readLoggingConfig(env: Record<string, string | undefined>) : { enabled: boolean } {
    const switched = env.CASA_LOGGING ?? 'on';

    if (switched !== 'on' && switched !== 'off') {
        throw new Error(`CASA_LOGGING must be "on" or "off", not ${JSON.stringify(switched)}`);
    }

    return { enabled: switched === 'on' };
}

export interface LoggingModuleOptions {
    store: LoggingStore;
    /** The hub's dashboards, credentials included, to take their values from. */
    dashboards: DashboardStore;
    history: History;
    startDriver(id: string, connection: LoggedConnection, sources: readonly DataSource[], events: DriverEvents) : DriverLink;
    log: (message: string) => void;
    now?: () => number;
    /** The runtime's tick; 0 in tests. */
    tickMs?: number;
    /** Timers for the history; false in tests, which flush themselves. */
    timers?: boolean;
    /** Closes what the drivers use (the bridge), after them. */
    onClose?: () => void;
    /** The history's size on disk, in bytes, for the admin page. */
    historyBytes?: () => number;
    /** Where the history's points go to InfluxDB (DL-19); the history hands them over as it writes. */
    influx?: InfluxSink;
    /** How an InfluxDB is reached for its test; the platform's `fetch` when left out. */
    fetch?: typeof fetch;
    /** What the driver of one of the logger's connections calls a source (`value_names.ts`); undefined when it cannot tell (yet). */
    nameOf?: (connection: string, driver: string, options: Readonly<Record<string, unknown>>) => Promise<string | undefined>;
    /** The port the hub listens on, which a pushing device is given with its path (DL-13). */
    port?: number;
    /** Hands a device's push to its receiving connection's driver (DL-13); none: pushes are refused. */
    receive?: (id: string, connection: LoggedConnection, request: PushRequest) => Promise<PushAnswer>;
    /** What that driver calls the fields it gives (its choices of `attribute`), to name their values. */
    fieldsOf?: (id: string, connection: LoggedConnection) => Promise<Choice[]>;
}

/** What came of a pushing connection's pushes, for the admin page (DL-14, DL-15). */
export interface PushStatus {
    /** The last push, its fields as they came (those that identify the station left out). */
    last?: { at: number; fields: Record<string, string> };
    /** Pushes refused: from outside the home network, or with a wrong secret. */
    refused?: { count: number; last: { at: number; reason: string } };
}

/** What the admin page shows of the logger (DL-8, DL-23). */
export interface LoggingStatus {
    keep: LoggingConfig['keep'];
    connections: { id: string; driver: string; from?: { dashboard: string; connection: string }; following?: true; kept?: LoggedConnection['kept'] }[];
    values: (ValueStatus & { from?: { dashboard: string; tile: string; source: string } })[];
}

/** A connection of a dashboard the hub keeps, offered to copy in (DL-1). */
export interface DashboardConnection {
    dashboard: string;
    connection: string;
    driver: string;
    /** The logger's connection that reads the same system, if one does. */
    logged?: string;
}

/** What the admin page sets up (DL-23): the status with the configuration behind it. Admins only: it holds credentials. */
export interface LoggingOverview extends Omit<LoggingStatus, 'connections' | 'values'> {
    connections: (LoggingStatus['connections'][number] & { config: Record<string, unknown>; push?: PushStatus })[];
    values: (LoggingStatus['values'][number] & { options: Record<string, unknown>; unit?: string; transform?: string; usedBy: string[] })[];
    dashboardConnections: DashboardConnection[];
    historyBytes?: number;
    /** The InfluxDBs, with their credentials, and how writing to each is doing (DL-19, DL-20). */
    influx: (InfluxTarget & { status?: InfluxStatus })[];
    /** The port pushing devices are given (DL-13). */
    pushPort?: number;
}

/** A logged value, as a device chooses one to read its history (DL-22). */
export interface HistoryValue {
    signature: string;
    name: string;
    unit?: string;
    connection: string;
    last?: { value: number; at: number };
}

export interface LoggingModule extends ServiceModule {
    /** Reads the configuration and starts logging. */
    start() : Promise<void>;
    status() : LoggingStatus;
    overview() : Promise<LoggingOverview>;
    /** Names the values the hub names, from their drivers (`autoName`): after each start, and in tests. */
    nameValues() : Promise<void>;
    /** A change from the admin page; its error when it cannot be made. */
    apply(change: LoggingChange) : Promise<{ ok: true } | { ok: false; error: string }>;
    /** A tile's source, logged as the one editing its dashboard asks (DL-27): its signature, or why not. */
    logSource(source: DashboardSource) : Promise<{ ok: true; signature: string } | { ok: false; error: string }>;
    /** A dashboard of the hub saved, renamed or deleted: the connections following it follow (hub-usability.md HB-19, HB-22). */
    dashboardChanged(event: DashboardChange) : Promise<void>;
    /** Looks for due values now (tests, whose runtime does not tick by itself). */
    tick() : void;
}

/**
 * The configuration with a value for each field a push gave that its connection does not log yet
 * (DL-13: every field is logged), named as its driver lists it, in that order; the same one when
 * it logs them all. A value turned off stays so.
 */
export function withPushedValues(config: LoggingConfig, id: string, fields: readonly string[], listed: readonly Choice[]) : LoggingConfig {
    const connection = config.connections[id];

    if (!connection) {
        return config;
    }

    const known = new Set(config.values.map((value) => value.signature));
    const rank = (field: string) : number => {
        const index = listed.findIndex((choice) => choice.value === field);

        return index < 0 ? listed.length : index;
    };
    const added: LoggedValue[] = [];

    for (const field of [...fields].sort((one, other) => rank(one) - rank(other))) {
        const options = { attribute: field };
        const signature = signatureOf(connection.driver, connection.config, options);

        if (signature === undefined || known.has(signature)) {
            continue;
        }

        const choice = listed.find((each) => each.value === field);
        const unit = choice?.gives?.kind === 'number' ? choice.gives.unit : undefined;

        added.push({ signature, connection: id, options, name: choice?.label ?? field, ...(unit ? { unit } : {}) });
    }

    return added.length === 0 ? config : { ...config, values: [...config.values, ...added] };
}

export function createLoggingModule(options: LoggingModuleOptions) : LoggingModule {
    const { store, dashboards, history, log } = options;
    let config: LoggingConfig | undefined;
    let logger: Logger | undefined;
    let closed = false;
    /** The last value read of each value, kept across the logger's starts. */
    const lastRead = new Map<string, { value: number; at: number }>();
    /** Changes one at a time, each on the configuration the one before left. */
    let queue: Promise<unknown> = Promise.resolve();
    const timers: ReturnType<typeof setInterval>[] = [];
    /** What came of each pushing connection's pushes; not kept across starts. */
    const pushes = new Map<string, PushStatus>();
    const pushLimit = createRateLimit(PUSHES_A_MINUTE, 60_000);
    const pushLog = quietLog(log, { windowMs: 10 * 60_000 });
    const now = options.now ?? Date.now;

    function restart() : void {
        logger?.dispose();
        logger = undefined;

        if (!config || closed) {
            return;
        }

        logger = startLogger({
            config,
            history,
            startDriver: options.startDriver,
            // Saved, without starting again: the logger stops keeping it by itself.
            onNotNumber: (signature) => void change((current) => markNotNumber(current, signature), { restart: false }),
            lastRead,
            ...(options.now ? { now: options.now } : {}),
            ...(options.tickMs !== undefined ? { tickMs: options.tickMs } : {}),
        });
    }

    /** Runs `task` after the changes before it. */
    function queued<T>(task: () => Promise<T>) : Promise<T> {
        const result = queue.then(task);

        queue = result.catch(() => undefined);

        return result;
    }

    /** Keeps `next`, and starts again with it when what is read changed (`restarts`). */
    async function keep(next: LoggingConfig, restarts: boolean) : Promise<void> {
        await store.write(next);
        config = next;
        options.influx?.setTargets(next.influx);

        if (restarts) {
            restart();
            scheduleNaming();
        }
    }

    /** Applies `edit` to the configuration; when it gives a new one, saves it and (unless told not to) starts again with it. */
    function change(edit: (current: LoggingConfig) => Promise<LoggingConfig> | LoggingConfig, { restart: restarts = true } = {}) : Promise<void> {
        return queued(async () => {
            if (!config || closed) {
                return;
            }

            const next = await edit(config);

            if (next !== config) {
                await keep(next, restarts);
            }
        }).catch((error: unknown) => log(`logging: ${error instanceof Error ? error.message : String(error)}`));
    }

    /** How long after a start the values are named: the drivers have read their systems by then. */
    const NAME_AFTER_MS = 15_000;
    let naming: ReturnType<typeof setTimeout> | undefined;

    /** Each value the hub names gets its driver's name for it; one whose driver cannot tell yet keeps its own, until the next start. */
    async function nameValues() : Promise<void> {
        const current = config;

        if (!current || !options.nameOf) {
            return;
        }

        const names = new Map<string, string>();

        for (const value of current.values.filter((each) => each.autoName && !each.off && !each.notNumber)) {
            const connection = current.connections[value.connection];
            const name = connection ? await options.nameOf(value.connection, connection.driver, value.options).catch(() => undefined) : undefined;

            if (name && name !== value.name) {
                names.set(value.signature, name);
            }
        }

        if (names.size === 0) {
            return;
        }

        await change((latest) => ({
            ...latest,
            values: latest.values.map((value) => {
                const name = value.autoName ? names.get(value.signature) : undefined;

                return name ? { ...value, name } : value;
            }),
        }), { restart: false });
        log(`logging: ${names.size} value${names.size === 1 ? '' : 's'} named by ${names.size === 1 ? 'its driver' : 'their drivers'}`);
    }

    /** Names the values a while after the drivers started (not in tests, which call `nameValues`). */
    function scheduleNaming() : void {
        if (options.timers === false || !options.nameOf) {
            return;
        }

        clearTimeout(naming);
        naming = setTimeout(() => void nameValues(), NAME_AFTER_MS);
        naming.unref();
    }

    function apply(request: LoggingChange) : Promise<{ ok: true } | { ok: false; error: string }> {
        return queued(async () => {
            if (!config || closed) {
                return { ok: false as const, error: 'Logging has stopped.' };
            }

            let edited: Edited;

            if (request.kind === 'copyConnection' || request.kind === 'followConnection') {
                const found = await dashboards.read(request.dashboard);
                const parsed = found ? parseDashboard(found.text) : undefined;

                if (!found || !parsed?.ok) {
                    edited = { ok: false, error: `There is no dashboard "${request.dashboard}".` };
                } else if (request.kind === 'copyConnection') {
                    edited = withCopiedConnection(config, request.dashboard, parsed.dashboard, request.connection, found.id);
                } else {
                    edited = withFollowedConnection(config, request.id, request.dashboard, parsed.dashboard, request.connection, found.id);
                }
            } else {
                edited = applyChange(config, request);
            }

            if (!edited.ok) {
                return edited;
            }

            let next = edited.config;

            // What came of a connection's pushes goes with it: one added again by its name starts afresh.
            for (const id of pushes.keys()) {
                if (!Object.hasOwn(next.connections, id)) {
                    pushes.delete(id);
                }
            }

            await keep(next, readsDiffer(config, next));
            log(`logging: changed on the admin page (${request.kind})`);

            return { ok: true as const };
        });
    }

    function logSource(source: DashboardSource) : Promise<{ ok: true; signature: string } | { ok: false; error: string }> {
        return queued(async () => {
            if (!config || closed) {
                return { ok: false as const, error: 'Logging has stopped.' };
            }

            const logged = withSource(config, source, (await dashboards.read(source.dashboard))?.id);

            if (!logged.ok || logged.config === config) {
                return logged.ok ? { ok: true as const, signature: logged.signature } : logged;
            }

            await keep(logged.config, readsDiffer(config, logged.config));
            log(`logging: a value of the dashboard "${source.dashboard}" added, as its editor asked`);

            return { ok: true as const, signature: logged.signature };
        });
    }

    /**
     * The hub's dashboards with ids, and their connections, credentials included; and the ids of them
     * all, those whose file is not JSON too: undefined when one has none.
     */
    async function dashboardConnections() : Promise<{ found: DashboardConnections[]; listed: Set<string> | undefined }> {
        const entries = await dashboards.list();
        const found = await Promise.all(entries.map(async ({ id, name }) => {
            const read = id === undefined ? undefined : await dashboards.read(name);
            const connections = read ? connectionsOf(read.text) : undefined;

            return id !== undefined && connections ? { id, name, connections } : undefined;
        }));
        const ids = entries.flatMap(({ id }) => (id === undefined ? [] : [id]));

        return { found: found.filter((entry) => entry !== undefined), listed: ids.length === entries.length ? new Set(ids) : undefined };
    }

    /** Says which connections became logging's own, and why (HB-22): of the dashboard `dashboard`, or each of its own. */
    function logKept(before: LoggingConfig, after: LoggingConfig, dashboard?: string) : void {
        for (const [id, connection] of Object.entries(after.connections)) {
            if (connection.kept && !before.connections[id]?.kept) {
                const name = dashboard ?? connection.from?.dashboard ?? '';

                log(`logging: the connection "${id}" is logging's own now: ${connection.kept.why === 'deleted' ? `the dashboard "${name}" was deleted` : `the dashboard "${name}" no longer has it`}`);
            }
        }
    }

    function dashboardChanged(event: DashboardChange) : Promise<void> {
        const { id } = event;

        if (id === undefined) {
            return Promise.resolve();
        }

        return change(async (current) => {
            const at = new Date(now());

            switch (event.kind) {
                case 'saved': {
                    const read = await dashboards.read(event.name);
                    const connections = read ? connectionsOf(read.text) : undefined;
                    const next = connections ? followSaved(current, { id, name: event.name, connections }, at) : current;

                    logKept(current, next, event.name);

                    return next;
                }

                case 'renamed':
                    return followRenamed(current, id, event.to);

                case 'deleted': {
                    const next = followDeleted(current, id, at);

                    logKept(current, next, event.name);

                    return next;
                }
            }
        });
    }

    function markNotNumber(current: LoggingConfig, signature: string) : LoggingConfig {
        const value = current.values.find((each) => each.signature === signature);

        if (!value || value.notNumber) {
            return current;
        }

        log(`logging: "${value.name}" gives no number; it is not logged`);

        return { ...current, values: current.values.map((each) => (each === value ? { ...each, notNumber: true as const } : each)) };
    }

    async function readDashboard(name: string) : Promise<Dashboard | undefined> {
        const found = await dashboards.read(name);
        const parsed = found ? parseDashboard(found.text) : undefined;

        return parsed?.ok ? parsed.dashboard : undefined;
    }

    function status() : LoggingStatus {
        const current = config;

        if (!current) {
            return { keep: { rawDays: 0, rollupDays: 0 }, connections: [], values: [] };
        }

        const fromOf = new Map(current.values.map((value) => [value.signature, value.from]));

        return {
            keep: current.keep,
            // Their configuration stays on the hub: it holds credentials.
            connections: Object.entries(current.connections).map(([id, connection]) => ({
                id,
                driver: connection.driver,
                ...(connection.from ? { from: connection.from } : {}),
                ...(connection.follows ? { following: true as const } : {}),
                ...(connection.kept ? { kept: connection.kept } : {}),
            })),
            values: (logger?.status(current) ?? []).map((value) => {
                const from = fromOf.get(value.signature);

                return { ...value, ...(from ? { from: { dashboard: from.dashboard, tile: from.tile, source: from.source } } : {}) };
            }),
        };
    }

    async function overview() : Promise<LoggingOverview> {
        const current = config;
        const shown = status();

        if (!current) {
            return { ...shown, connections: [], values: [], dashboardConnections: [], influx: [] };
        }

        const usedBy = new Map<string, string[]>();
        const dashboardConnections: DashboardConnection[] = [];

        for (const entry of await dashboards.list()) {
            const dashboard = await readDashboard(entry.name);

            if (!dashboard) {
                continue;
            }

            for (const [name, connection] of Object.entries(dashboard.connections)) {
                if (!Object.hasOwn(BUILT_IN_MANIFESTS, connection.driver)) {
                    continue;
                }

                const system = connectionSignatureOf(connection.driver, connection.config);
                const logged = Object.entries(current.connections).find(([, each]) => connectionSignatureOf(each.driver, each.config) === system)?.[0];

                dashboardConnections.push({ dashboard: entry.name, connection: name, driver: connection.driver, ...(logged !== undefined ? { logged } : {}) });
            }

            for (const screen of dashboard.screens) {
                for (const tile of tilesOf(screen)) {
                    for (const source of Object.values(tile.dataSources)) {
                        const connection = dashboard.connections[source.connection];
                        const signature = connection ? signatureOf(connection.driver, connection.config, source.params) : undefined;

                        if (signature === undefined) {
                            continue;
                        }

                        const names = usedBy.get(signature) ?? [];

                        if (!names.includes(entry.name)) {
                            usedBy.set(signature, [...names, entry.name]);
                        }
                    }
                }
            }
        }

        const byValue = new Map(current.values.map((value) => [value.signature, value]));
        const historyBytes = options.historyBytes?.();
        const influxStatus = options.influx?.status() ?? {};

        return {
            ...shown,
            connections: shown.connections.map((connection) => {
                const push = isReceiving(connection.driver) ? pushes.get(connection.id) : undefined;

                return { ...connection, config: current.connections[connection.id]?.config ?? {}, ...(push ? { push } : {}) };
            }),
            values: shown.values.map((value) => {
                const logged = byValue.get(value.signature);

                return {
                    ...value,
                    options: logged?.options ?? {},
                    ...(logged?.unit ? { unit: logged.unit } : {}),
                    ...(logged?.transform ? { transform: logged.transform } : {}),
                    usedBy: usedBy.get(value.signature) ?? [],
                };
            }),
            dashboardConnections,
            ...(historyBytes !== undefined ? { historyBytes } : {}),
            influx: current.influx.map((target) => ({ ...target, ...(influxStatus[target.id] ? { status: influxStatus[target.id] } : {}) })),
            ...(options.port !== undefined ? { pushPort: options.port } : {}),
        };
    }

    /** The values with a history: all but those that never gave a number. */
    function historyValues() : HistoryValue[] {
        return (config?.values ?? []).filter((value) => !value.notNumber).map((value) => {
            const last = history.latest(tagsOf(value));

            return { signature: value.signature, name: value.name, ...(value.unit ? { unit: value.unit } : {}), connection: value.connection, ...(last ? { last } : {}) };
        });
    }

    /** Counts a refused push for the admin page, and says why in the log (once in a while). */
    function refusePush(context: RequestContext, id: string, reason: string, status: number) : unknown {
        const known = pushes.get(id) ?? {};

        pushes.set(id, { ...known, refused: { count: (known.refused?.count ?? 0) + 1, last: { at: now(), reason } } });
        pushLog(`logging: a push to "${id}" refused: ${reason} (${context.remoteAddress})`);

        return sendJson(context.reply, status, { error: `Refused: ${reason}.` });
    }

    /**
     * A device's push (DL-13 to DL-16): from the home network, with its connection's secret. Each
     * numeric field is a value of that connection, added as it first comes; each is kept as the
     * logger keeps what it reads, through its transform.
     */
    async function receivePush(context: RequestContext) : Promise<unknown> {
        const { request, reply } = context;
        const named = splitPushUrl(request.url);
        const found = named && config ? Object.entries(config.connections).find(([, each]) => isReceiving(each.driver) && each.config.path === named.name) : undefined;

        if (!named || !found || !options.receive) {
            return sendJson(reply, 404, { error: 'There is no such device: add its connection on the admin page, under Data logging.' });
        }

        const [id, connection] = found;

        if (!context.isHomeNetwork) {
            return refusePush(context, id, 'not from the home network', 403);
        }

        if (!isPushSecret(named.secret, connection.config.secret)) {
            return refusePush(context, id, 'a wrong secret in its path', 403);
        }

        if (!pushLimit.take(id)) {
            return sendJson(reply, 429, { error: 'Too many pushes: one every few seconds at most.' });
        }

        const method = request.method === 'POST' || request.method === 'PUT' ? request.method : 'GET';
        const body = typeof request.body === 'string' ? request.body : undefined;
        const contentType = request.headers['content-type'];
        let answer: PushAnswer;

        try {
            answer = await options.receive(id, connection, { method, query: named.query, ...(contentType ? { contentType } : {}), ...(body !== undefined ? { body } : {}) });
        } catch (error) {
            pushLog(`logging: "${id}" could not read a push: ${error instanceof Error ? error.message : String(error)}`);

            return sendJson(reply, 500, { error: 'The hub could not read it.' });
        }

        const at = now();

        pushes.set(id, { ...pushes.get(id), last: { at, fields: answer.fields ?? {} } });

        if (answer.status !== 200 || !answer.values) {
            return sendJson(reply, answer.status === 200 ? 400 : answer.status, { error: answer.error ?? 'Nothing in it was taken.' });
        }

        const values = answer.values;
        const logged = new Set((config?.values ?? []).filter((value) => value.connection === id).map((value) => String(value.options.attribute)));
        const fresh = Object.keys(values).filter((field) => !logged.has(field));

        if (fresh.length > 0) {
            const listed = await options.fieldsOf?.(id, connection).catch(() => []) ?? [];

            await change((current) => withPushedValues(current, id, fresh, listed), { restart: false });
        }

        for (const value of config?.values ?? []) {
            const number = value.connection === id && !value.off ? values[String(value.options.attribute)] : undefined;
            const transformed = number === undefined ? null : transformValue(number, value.transform);

            if (transformed !== null) {
                lastRead.set(value.signature, { value: transformed, at });
                history.record(tagsOf(value), transformed, at);
            }
        }

        return sendJson(reply, 200, { ok: true });
    }

    return {
        name: 'logging',

        async start() {
            config = await store.read();
            // Values named after their tile's id before 2026-11-14: their drivers name them now.
            config = { ...config, values: config.values.map((value) => (!value.autoName && isNamedAfterTileId(value) ? { ...value, autoName: true as const } : value)) };

            // Values logged with a tile's history before 2026-12-17 read their value now (demo-driver.md DM-18).
            const valuesNow = withValuesNow(config);

            if (valuesNow !== config) {
                const count = config.values.filter((value) => Object.hasOwn(value.options, 'history')).length;

                await store.write(valuesNow);
                config = valuesNow;
                log(`logging: ${count} value${count === 1 ? '' : 's'} logged with ${count === 1 ? 'its' : 'their'} history ${count === 1 ? 'reads its' : 'read their'} value now`);
            }

            // The dashboards as they are now, which may have changed while the hub was down: logging follows them (HB-19, HB-22).
            if (Object.values(config.connections).some((connection) => connection.from && !connection.kept) || config.values.some((value) => value.from)) {
                const before = config;
                const { found, listed } = await dashboardConnections();
                const next = followAtStart(before, found, listed, new Date(now()));

                if (next !== before) {
                    const count = Object.entries(next.connections).filter(([id, connection]) => connection.follows && !before.connections[id]?.follows).length;

                    await store.write(next);
                    config = next;

                    if (count > 0) {
                        log(`logging: ${count} connection${count === 1 ? '' : 's'} copied from dashboards follow${count === 1 ? 's' : ''} them now`);
                    }

                    logKept(before, next);
                }
            }

            options.influx?.setTargets(config.influx);
            restart();
            scheduleNaming();

            const values = config.values.filter((value) => !value.off && !value.notNumber).length;

            log(`logging: ${values} value${values === 1 ? '' : 's'} of ${Object.keys(config.connections).length} connection${Object.keys(config.connections).length === 1 ? '' : 's'}`);

            if (options.timers !== false) {
                timers.push(
                    setInterval(() => {
                        history.flush();
                        void options.influx?.send();
                    }, FLUSH_MS),
                    setInterval(() => {
                        if (config) {
                            history.maintain(config.keep);
                        }
                    }, MAINTAIN_MS),
                );

                for (const timer of timers) {
                    timer.unref();
                }
            }
        },

        status,

        overview,

        nameValues,

        apply,
        logSource,

        dashboardChanged,

        tick: () => logger?.tick(),

        routes: [
            // A device's push (DL-13): anyone may try; the home network and the secret decide (DL-14).
            { method: 'GET', path: '/push/', permission: 'public', handle: receivePush },
            // A station sends no Origin and no cookie: as an app before pairing (forApps).
            { method: 'POST', path: '/push/', permission: 'public', forApps: true, bodyLimit: MAX_PUSH_BYTES, handle: receivePush },
            { method: 'PUT', path: '/push/', permission: 'public', forApps: true, bodyLimit: MAX_PUSH_BYTES, handle: receivePush },
            {
                method: 'GET',
                path: '/api/hub/logging',
                permission: 'devices.admin',
                browserOnly: true,
                handle: async ({ reply }) => sendJson(reply, 200, await overview()),
            },
            // A paired device's, as reading a dashboard is (DL-24): the history of what is logged.
            {
                method: 'GET',
                path: '/api/hub/history/values',
                permission: 'dashboards.read',
                handle: ({ reply }) => sendJson(reply, 200, { values: historyValues() }),
            },
            {
                method: 'GET',
                path: '/api/hub/history',
                permission: 'dashboards.read',
                handle({ url, reply }) {
                    const question = config ? parseHistoryQuestion(url.searchParams, (options.now ?? Date.now)(), config.keep) : 'Logging has stopped.';

                    if (typeof question === 'string') {
                        return sendJson(reply, 400, { error: question });
                    }

                    const value = config?.values.find((each) => each.signature === question.signature);

                    if (!value) {
                        return sendJson(reply, 404, { error: 'This value is not logged on the hub.' });
                    }

                    const tags = tagsOf(value);
                    const points = question.read ? history.read(tags, question.read) : [history.latest(tags)].filter((point) => point !== undefined);
                    const read = lastRead.get(value.signature);
                    const lastPoint = points.at(-1);

                    // Every value: ends with the latest reading. A value that does not change is kept only every
                    // 5 minutes (DL-7), and its line would otherwise stop there, or be a single point.
                    if (question.read && question.read.grouping === undefined && question.read.func === undefined && read && read.at >= question.read.from && (!lastPoint || read.at > lastPoint.at)) {
                        points.push(read);
                    }

                    sendJson(reply, 200, {
                        name: value.name,
                        ...(value.unit ? { unit: value.unit } : {}),
                        readings: points.map((point) => ({ value: point.value, time: point.at })),
                    });
                },
            },
            {
                // A tile's source, from whoever may edit dashboards (DL-30, issue #49): only adding, never changing or stopping.
                method: 'POST',
                path: '/api/hub/logging/source',
                permission: 'dashboards.write',
                async handle({ request, reply }) {
                    const source = parseDashboardSource(readJson(request));

                    if (typeof source === 'string') {
                        return sendJson(reply, 400, { error: source });
                    }

                    const result = await logSource(source);

                    if (!result.ok) {
                        return sendJson(reply, 400, { error: result.error });
                    }

                    sendJson(reply, 200, { signature: result.signature });
                },
            },
            {
                // An InfluxDB as the admin page's form has it, tried from the hub, which writes to it (DL-19).
                method: 'POST',
                path: '/api/hub/logging/influx/test',
                permission: 'devices.admin',
                browserOnly: true,
                async handle({ request, reply }) {
                    const body = readJson(request) as { target?: unknown } | undefined;
                    const parsed = parseChange({ kind: 'keepInflux', target: body?.target });

                    if (typeof parsed === 'string' || parsed.kind !== 'keepInflux') {
                        return sendJson(reply, 400, { error: typeof parsed === 'string' ? parsed : 'An InfluxDB is needed.' });
                    }

                    sendJson(reply, 200, await testInflux(parsed.target, options.fetch));
                },
            },
            {
                method: 'POST',
                path: '/api/hub/logging/change',
                permission: 'devices.admin',
                browserOnly: true,
                async handle({ request, reply }) {
                    const parsed = parseChange(readJson(request));

                    if (typeof parsed === 'string') {
                        return sendJson(reply, 400, { error: parsed });
                    }

                    const result = await apply(parsed);

                    if (!result.ok) {
                        return sendJson(reply, 400, { error: result.error });
                    }

                    sendJson(reply, 200, await overview());
                },
            },
        ],

        close() {
            if (closed) {
                return;
            }

            closed = true;
            clearTimeout(naming);

            for (const timer of timers) {
                clearInterval(timer);
            }

            logger?.dispose();
            logger = undefined;
            history.close();
            options.onClose?.();
        },
    };
}

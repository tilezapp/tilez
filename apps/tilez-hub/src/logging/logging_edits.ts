import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { connectionSignatureOf, signatureOf } from '@tilez/drivers/signature';
import { compile } from '@tilez/layout';
import type { Dashboard } from '@tilez/model';
import { deepEqual } from '@tilez/util';
import { influxTargetProblem, type InfluxTarget } from './influx.ts';
import type { LoggedConnection, LoggedValue, LoggingConfig } from './logging_store.ts';
import { isReceiving, newPushSecret } from './push.ts';

// What the admin page changes of the logger (docs/specs/data-logging.md DL-23, step 2), as edits of
// its configuration: the settings, the connections (DL-1), and their values (DL-3, DL-5). Each is
// checked here, so that what the hub keeps is always one the logger can read. Copying a dashboard's
// connection needs the dashboard, which the module reads.

export type LoggingChange =
    | { kind: 'settings'; keep?: { rawDays?: number; rollupDays?: number } }
    /** Adds a connection, or changes one (and renames it, from `previous`). */
    | { kind: 'keepConnection'; id: string; driver: string; config: Record<string, unknown>; previous?: string }
    | { kind: 'copyConnection'; dashboard: string; connection: string }
    /** Points a connection of logging's own at a dashboard's connection, which it follows from then on (hub-usability.md HB-22). */
    | { kind: 'followConnection'; id: string; dashboard: string; connection: string }
    | { kind: 'removeConnection'; id: string }
    | { kind: 'addValues'; connection: string; values: { options: Record<string, unknown>; name: string; unit?: string }[] }
    /** null removes a unit or a transform. */
    | { kind: 'changeValue'; signature: string; name?: string; unit?: string | null; transform?: string | null; off?: boolean }
    | { kind: 'removeValue'; signature: string }
    /** Adds an InfluxDB, or changes one (and renames it, from `previous`) (DL-19). */
    | { kind: 'keepInflux'; target: InfluxTarget; previous?: string }
    | { kind: 'removeInflux'; id: string };

/** The configuration after a change, or why it cannot be made. */
export type Edited = { ok: true; config: LoggingConfig } | { ok: false; error: string };

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_NAME = 200;
const MAX_DAYS = 100 * 365;

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A tag's name for a source's option. No tag is called `value` (the owner, 2026-11-14): InfluxDB's
 * field is, and a tag of the same name makes a bare `value` ambiguous in its queries. Where drivers
 * have a `value` option (EVCC, the demo, the weather) it says which reading, as `attribute` does
 * elsewhere (Hubitat, Home Assistant), so it is called that.
 */
function tagNameOf(option: string, options: Readonly<Record<string, unknown>>) : string {
    if (option !== 'value') {
        return option;
    }

    return Object.hasOwn(options, 'attribute') ? 'value_option' : 'attribute';
}

/**
 * A value's tags in the history, and InfluxDB's (DL-17, DL-19): its connection and its source's
 * options, as text. An option without a value has no tag: InfluxDB takes no empty tag.
 */
export function tagsOf(value: LoggedValue) : Record<string, string> {
    const tags: Record<string, string> = {};

    for (const [key, option] of Object.entries(value.options)) {
        if (key !== 'id' && key !== 'refreshInterval' && option !== undefined && option !== null && option !== '') {
            tags[tagNameOf(key, value.options)] = typeof option === 'object' ? JSON.stringify(option) : String(option);
        }
    }

    tags.connection = value.connection;

    return tags;
}

/** A change as the admin page sends it, checked for its shape; a text says what is wrong. */
export function parseChange(body: unknown) : LoggingChange | string {
    if (!isRecord(body) || typeof body.kind !== 'string') {
        return 'A change is needed ("kind").';
    }

    const text = (key: string) : boolean => typeof body[key] === 'string';

    switch (body.kind) {
        case 'settings': {
            const keep = body.keep;

            if (keep !== undefined && (!isRecord(keep) || [keep.rawDays, keep.rollupDays].some((days) => days !== undefined && typeof days !== 'number'))) {
                return '"keep" has numbers of days.';
            }

            return body as LoggingChange;
        }

        case 'keepConnection':
            return text('id') && text('driver') && isRecord(body.config) && (body.previous === undefined || text('previous')) ? (body as LoggingChange) : 'A connection needs an id, a driver and a configuration.';

        case 'copyConnection':
            return text('dashboard') && text('connection') ? (body as LoggingChange) : 'Say which dashboard and connection.';

        case 'followConnection':
            return text('id') && text('dashboard') && text('connection') ? (body as LoggingChange) : 'Say which connection, and which dashboard and connection it follows.';

        case 'removeConnection':
            return text('id') ? (body as LoggingChange) : 'Say which connection.';

        case 'addValues':
            return text('connection') && Array.isArray(body.values) && body.values.every((value) => isRecord(value) && isRecord(value.options) && typeof value.name === 'string' && (value.unit === undefined || typeof value.unit === 'string'))
                ? (body as LoggingChange)
                : 'Values need a connection, and each its options and a name.';

        case 'changeValue': {
            const isTextOrNull = (key: string) : boolean => body[key] === undefined || body[key] === null || typeof body[key] === 'string';

            return text('signature') && (body.name === undefined || text('name')) && isTextOrNull('unit') && isTextOrNull('transform') && (body.off === undefined || typeof body.off === 'boolean')
                ? (body as LoggingChange)
                : 'Say which value, and what changes.';
        }

        case 'removeValue':
            return text('signature') ? (body as LoggingChange) : 'Say which value.';

        case 'keepInflux': {
            const target = body.target;
            const isTarget = isRecord(target) && typeof target.id === 'string' && typeof target.url === 'string' && (target.version === 1 || target.version === 2)
                && ['database', 'username', 'password', 'org', 'bucket', 'token'].every((key) => target[key] === undefined || typeof target[key] === 'string')
                && (target.off === undefined || target.off === true);

            return isTarget && (body.previous === undefined || text('previous')) ? (body as LoggingChange) : 'An InfluxDB needs a name, an address and its version, 1 or 2.';
        }

        case 'removeInflux':
            return text('id') ? (body as LoggingChange) : 'Say which InfluxDB.';

        default:
            return `There is no change "${body.kind}".`;
    }
}

function days(value: number | undefined, current: number, what: string) : number | string {
    if (value === undefined) {
        return current;
    }

    return Number.isInteger(value) && value >= 1 && value <= MAX_DAYS ? value : `${what} is a whole number of days, from 1 to ${MAX_DAYS}.`;
}

/** The logger's connection, other than `except`, that reads the same system. */
function sameSystem(config: LoggingConfig, driver: string, connectionConfig: Record<string, unknown>, except: string | undefined) : string | undefined {
    const signature = connectionSignatureOf(driver, connectionConfig);

    return Object.entries(config.connections).find(([id, each]) => id !== except && connectionSignatureOf(each.driver, each.config) === signature)?.[0];
}

function changeSettings(config: LoggingConfig, change: Extract<LoggingChange, { kind: 'settings' }>) : Edited {
    const rawDays = days(change.keep?.rawDays, config.keep.rawDays, 'Every value');
    const rollupDays = days(change.keep?.rollupDays, config.keep.rollupDays, 'The hourly averages');

    if (typeof rawDays === 'string' || typeof rollupDays === 'string') {
        return { ok: false, error: typeof rawDays === 'string' ? rawDays : (rollupDays as string) };
    }

    if (rollupDays < rawDays) {
        return { ok: false, error: 'Hourly averages are kept at least as long as every value.' };
    }

    return { ok: true, config: { ...config, keep: { rawDays, rollupDays } } };
}

function keepConnection(config: LoggingConfig, change: Extract<LoggingChange, { kind: 'keepConnection' }>) : Edited {
    const { id, driver } = change;
    const previous = change.previous ?? (Object.hasOwn(config.connections, id) ? id : undefined);
    const before = previous === undefined ? undefined : config.connections[previous];

    if (previous !== undefined && !before) {
        return { ok: false, error: `There is no connection "${previous}".` };
    }

    if (!NAME.test(id)) {
        return { ok: false, error: 'A name of letters, digits, "-" and "_", at most 64.' };
    }

    if (id !== previous && Object.hasOwn(config.connections, id)) {
        return { ok: false, error: `There is a connection called "${id}" already.` };
    }

    if (!Object.hasOwn(BUILT_IN_MANIFESTS, driver)) {
        return { ok: false, error: `"${driver}" is not a built-in driver: only those run on the hub.` };
    }

    if (before && before.driver !== driver) {
        return { ok: false, error: 'A connection keeps its driver.' };
    }

    const same = sameSystem(config, driver, change.config, previous);

    if (same !== undefined) {
        return { ok: false, error: isReceiving(driver) ? `The connection "${same}" takes pushes at this name already.` : `The connection "${same}" reads this system already.` };
    }

    // A receiving connection's device pushes to /push/<path>/<secret> (DL-13): the hub makes its secret.
    const kept = isReceiving(driver) && (typeof change.config.secret !== 'string' || change.config.secret.trim() === '') ? { ...change.config, secret: newPushSecret() } : change.config;

    // With its settings changed here, one taken from a dashboard becomes logging's own, plainly
    // (hub-usability.md HB-19): following the dashboard, the next save there would take the change back.
    const keepsOrigin = before !== undefined && deepEqual(before.config, kept);
    const changed: LoggedConnection = {
        ...(keepsOrigin && before.from ? { from: before.from } : {}),
        ...(keepsOrigin && before.follows ? { follows: before.follows } : {}),
        ...(keepsOrigin && before.kept ? { kept: before.kept } : {}),
        driver,
        config: { ...kept },
    };

    // In its place in the list, also under a new name; a new one last.
    const connections: Record<string, LoggedConnection> = previous === undefined
        ? { ...config.connections, [id]: changed }
        : Object.fromEntries(Object.entries(config.connections).map(([each, connection]) => (each === previous ? [id, changed] : [each, connection])));

    // Its values follow it: a new name, and a new signature when its system's settings changed. Logged
    // under a new name, a value's tags change: its history goes on in a new series (DL-17).
    const values = config.values.map((value) => (value.connection === previous ? { ...value, connection: id, signature: signatureOf(driver, kept, value.options) ?? value.signature } : value));

    return { ok: true, config: { ...config, connections, values } };
}

/**
 * The dashboard's connection, taken in under a free name (DL-1), following it when the dashboard's id
 * is known (hub-usability.md HB-19); a system read already is not read twice.
 */
export function withCopiedConnection(config: LoggingConfig, dashboardName: string, dashboard: Dashboard, name: string, dashboardId?: string) : Edited & { id?: string } {
    const connection = dashboard.connections[name];

    if (!connection) {
        return { ok: false, error: `The dashboard "${dashboardName}" has no connection "${name}".` };
    }

    if (!Object.hasOwn(BUILT_IN_MANIFESTS, connection.driver)) {
        return { ok: false, error: `"${connection.driver}" is not a built-in driver: it cannot be logged on the hub yet.` };
    }

    const same = sameSystem(config, connection.driver, connection.config, undefined);

    if (same !== undefined) {
        return { ok: false, error: `The connection "${same}" reads this system already.` };
    }

    let id = name;

    for (let number = 2; Object.hasOwn(config.connections, id); number++) {
        id = `${name}-${number}`;
    }

    return {
        ok: true,
        id,
        config: {
            ...config,
            connections: {
                ...config.connections,
                [id]: {
                    driver: connection.driver,
                    config: { ...connection.config },
                    from: { dashboard: dashboardName, connection: name },
                    ...(dashboardId === undefined ? {} : { follows: { dashboard: dashboardId, connection: name } }),
                },
            },
        },
    };
}

/**
 * A connection of logging's own, kept from a dashboard or set up here, pointed at a dashboard's
 * connection of its kind (hub-usability.md HB-22): it takes that connection's settings and follows
 * it from then on, and its values go on through it, as after a change of its settings here.
 */
export function withFollowedConnection(config: LoggingConfig, id: string, dashboardName: string, dashboard: Dashboard, name: string, dashboardId: string | undefined) : Edited {
    const current = config.connections[id];
    const followed = dashboard.connections[name];

    if (!current) {
        return { ok: false, error: `There is no connection "${id}".` };
    }

    if (isReceiving(current.driver)) {
        return { ok: false, error: 'A connection that takes pushes is Data logging\'s own: it follows no dashboard.' };
    }

    if (!followed) {
        return { ok: false, error: `The dashboard "${dashboardName}" has no connection "${name}".` };
    }

    if (followed.driver !== current.driver) {
        return { ok: false, error: `"${name}" in "${dashboardName}" is another kind of connection.` };
    }

    if (dashboardId === undefined) {
        return { ok: false, error: `The dashboard "${dashboardName}" cannot be followed.` };
    }

    // Its values follow the new settings as after a change here; then it follows the dashboard's.
    const changed = keepConnection(config, { kind: 'keepConnection', id, previous: id, driver: current.driver, config: followed.config });

    if (!changed.ok) {
        return changed;
    }

    const connection = { driver: current.driver, config: { ...followed.config }, from: { dashboard: dashboardName, connection: name }, follows: { dashboard: dashboardId, connection: name } };

    return { ok: true, config: { ...changed.config, connections: { ...changed.config.connections, [id]: connection } } };
}

function addValues(config: LoggingConfig, change: Extract<LoggingChange, { kind: 'addValues' }>) : Edited {
    const connection = config.connections[change.connection];

    if (!connection) {
        return { ok: false, error: `There is no connection "${change.connection}".` };
    }

    const values = [...config.values];

    for (const added of change.values) {
        const name = added.name.trim();
        const signature = signatureOf(connection.driver, connection.config, added.options);

        if (name === '' || name.length > MAX_NAME) {
            return { ok: false, error: `A value needs a name, of at most ${MAX_NAME} characters.` };
        }

        if (signature === undefined) {
            return { ok: false, error: `"${connection.driver}" is not a built-in driver.` };
        }

        const index = values.findIndex((value) => value.signature === signature);

        if (index >= 0) {
            // Logged already: ticked again, it is read again.
            const { off: _off, ...known } = values[index]!;

            values[index] = known;
            continue;
        }

        const unit = added.unit?.trim();

        values.push({ signature, connection: change.connection, options: { ...added.options }, name, ...(unit ? { unit } : {}) });
    }

    return { ok: true, config: { ...config, values } };
}

function changeValue(config: LoggingConfig, change: Extract<LoggingChange, { kind: 'changeValue' }>) : Edited {
    const value = config.values.find((each) => each.signature === change.signature);

    if (!value) {
        return { ok: false, error: 'That value is not logged.' };
    }

    const name = change.name?.trim() ?? value.name;

    if (name === '' || name.length > MAX_NAME) {
        return { ok: false, error: `A value needs a name, of at most ${MAX_NAME} characters.` };
    }

    const transform = change.transform === undefined ? value.transform : change.transform?.trim() || undefined;

    if (transform !== undefined && transform !== value.transform) {
        try {
            // Unknown names show only when it runs.
            compile(transform).evaluate({ value: 1 });
        } catch (error) {
            return { ok: false, error: `The transform does not work: ${error instanceof Error ? error.message : String(error)}` };
        }
    }

    const unit = change.unit === undefined ? value.unit : change.unit?.trim() || undefined;
    const off = change.off ?? value.off === true;
    // A new transform may make a number of what gave none: it is tried again.
    const notNumber = value.notNumber && transform === value.transform;
    const { unit: _unit, transform: _transform, off: _off, notNumber: _notNumber, autoName, ...rest } = value;
    const changed: LoggedValue = {
        ...rest,
        name,
        // A name given here is the admin's: the driver's labels no longer replace it.
        ...(autoName && change.name === undefined ? { autoName } : {}),
        ...(unit ? { unit } : {}),
        ...(transform ? { transform } : {}),
        ...(off ? { off: true as const } : {}),
        ...(notNumber ? { notNumber: true as const } : {}),
    };

    return { ok: true, config: { ...config, values: config.values.map((each) => (each === value ? changed : each)) } };
}

/** Only what a version uses, without empty fields: what InfluxDB 1 or 2 is written with. */
function cleanTarget(target: InfluxTarget) : InfluxTarget {
    const keys = target.version === 2 ? ['org', 'bucket', 'token'] as const : ['database', 'username', 'password'] as const;
    const kept: InfluxTarget = { id: target.id.trim(), version: target.version, url: target.url.trim() };

    for (const key of keys) {
        const value = target[key]?.trim();

        if (value) {
            kept[key] = value;
        }
    }

    return target.off ? { ...kept, off: true } : kept;
}

function keepInflux(config: LoggingConfig, change: Extract<LoggingChange, { kind: 'keepInflux' }>) : Edited {
    const target = cleanTarget(change.target);
    const previous = change.previous ?? (config.influx.some((each) => each.id === target.id) ? target.id : undefined);
    const problem = influxTargetProblem(target);

    if (problem) {
        return { ok: false, error: problem };
    }

    if (previous !== undefined && !config.influx.some((each) => each.id === previous)) {
        return { ok: false, error: `There is no InfluxDB "${previous}".` };
    }

    if (target.id !== previous && config.influx.some((each) => each.id === target.id)) {
        return { ok: false, error: `There is an InfluxDB called "${target.id}" already.` };
    }

    const influx = previous === undefined ? [...config.influx, target] : config.influx.map((each) => (each.id === previous ? target : each));

    return { ok: true, config: { ...config, influx } };
}

/** The configuration after `change`; taking a dashboard's connection is the module's, which reads the dashboard (`withCopiedConnection`, `withFollowedConnection`). */
export function applyChange(config: LoggingConfig, change: Exclude<LoggingChange, { kind: 'copyConnection' | 'followConnection' }>) : Edited {
    switch (change.kind) {
        case 'settings':
            return changeSettings(config, change);

        case 'keepConnection':
            return keepConnection(config, change);

        case 'removeConnection': {
            if (!Object.hasOwn(config.connections, change.id)) {
                return { ok: false, error: `There is no connection "${change.id}".` };
            }

            const connections = Object.fromEntries(Object.entries(config.connections).filter(([id]) => id !== change.id));

            return { ok: true, config: { ...config, connections, values: config.values.filter((value) => value.connection !== change.id) } };
        }

        case 'addValues':
            return addValues(config, change);

        case 'changeValue':
            return changeValue(config, change);

        case 'removeValue':
            if (!config.values.some((value) => value.signature === change.signature)) {
                return { ok: false, error: 'That value is not logged.' };
            }

            return { ok: true, config: { ...config, values: config.values.filter((value) => value.signature !== change.signature) } };

        case 'keepInflux':
            return keepInflux(config, change);

        case 'removeInflux':
            if (!config.influx.some((target) => target.id === change.id)) {
                return { ok: false, error: `There is no InfluxDB "${change.id}".` };
            }

            return { ok: true, config: { ...config, influx: config.influx.filter((target) => target.id !== change.id) } };
    }
}

/** What the logger reads of a configuration: a change elsewhere (a name, a unit, how long values are kept) needs no new start. */
function readsOf(config: LoggingConfig) : string {
    return JSON.stringify({
        connections: config.connections,
        values: config.values.map((value) => [value.signature, value.connection, value.options, value.transform, value.off, value.notNumber]),
    });
}

/** Whether the logger must start again for `next`. */
export const readsDiffer = (before: LoggingConfig, next: LoggingConfig) : boolean => readsOf(before) !== readsOf(next);

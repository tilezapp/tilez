import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { connectionSignatureOf, signatureOf, valueNowOptions } from '@tilez/drivers/signature';
import type { LoggedConnection, LoggedValue, LoggingConfig } from './logging_store.ts';
import { fallbackName } from './value_names.ts';

// A tile's source, logged when the one editing its dashboard asks for it (docs/specs/data-logging.md
// DL-26 to DL-31, issue #49). A value whose system the logger reads already joins that connection,
// read in the same call (the owner, QDL-11); otherwise the dashboard's connection is taken in, and
// follows it from then on (hub-usability.md HB-19).
// Whether a value gives a number is known only from its first reading (the logger's job).

/** A tile's source as its dashboard has it, to be logged (DL-27). */
export interface DashboardSource {
    /** The dashboard, and its connection's name there: where the value came from, to show it. */
    dashboard: string;
    connectionName: string;
    driver: string;
    config: Record<string, unknown>;
    options: Record<string, unknown>;
    /** The tile's title, as the value is named; without one, the hub names it (DL-3). */
    name?: string;
    /** The tile and its slot, to show where it came from. */
    tile?: string;
    source?: string;
}

export type SourceLogged = { ok: true; config: LoggingConfig; signature: string } | { ok: false; error: string };

const MAX_NAME = 200;

/** A free id for a connection copied from a dashboard: its name there, numbered when taken. */
function freeId(name: string, taken: Readonly<Record<string, unknown>>) : string {
    if (!Object.hasOwn(taken, name)) {
        return name;
    }

    let number = 2;

    while (Object.hasOwn(taken, `${name}-${number}`)) {
        number++;
    }

    return `${name}-${number}`;
}

/** The logger's connection that reads the same system, if it has one. */
function connectionOfSystem(connections: Readonly<Record<string, LoggedConnection>>, signature: string) : string | undefined {
    return Object.entries(connections).find(([, connection]) => connectionSignatureOf(connection.driver, connection.config) === signature)?.[0];
}

/**
 * The configuration with the source logged, and its signature. A value logged already is left as
 * it is, but read again if it was turned off, as the admin page's Add values does: its user asks
 * for it. The same object when nothing changed. `dashboardId`: the dashboard's id, which a new
 * connection follows, and the value keeps, to say the dashboard's name after a rename.
 */
export function withSource(config: LoggingConfig, source: DashboardSource, dashboardId?: string) : SourceLogged {
    const signature = Object.hasOwn(BUILT_IN_MANIFESTS, source.driver) ? signatureOf(source.driver, source.config, source.options) : undefined;

    if (signature === undefined) {
        return { ok: false, error: `"${source.driver}" is not a built-in driver: it cannot be logged on the hub yet.` };
    }

    const name = source.name?.trim();

    if (name !== undefined && name.length > MAX_NAME) {
        return { ok: false, error: `A value's name is at most ${MAX_NAME} characters.` };
    }

    const index = config.values.findIndex((value) => value.signature === signature);

    if (index >= 0) {
        const known = config.values[index]!;

        if (!known.off) {
            return { ok: true, config, signature };
        }

        const { off: _off, ...on } = known;
        const values = [...config.values];

        values[index] = on;

        return { ok: true, config: { ...config, values }, signature };
    }

    const connections = { ...config.connections };
    let id = connectionOfSystem(connections, connectionSignatureOf(source.driver, source.config) ?? '');

    if (id === undefined) {
        id = freeId(source.connectionName, connections);
        connections[id] = {
            driver: source.driver,
            config: { ...source.config },
            from: { dashboard: source.dashboard, connection: source.connectionName },
            ...(dashboardId === undefined ? {} : { follows: { dashboard: dashboardId, connection: source.connectionName } }),
        };
    }

    const value: LoggedValue = {
        signature,
        connection: id,
        // Its value now, also from a tile that shows its past (demo-driver.md DM-18): a series is no number.
        options: valueNowOptions(source.options),
        // Without a title, what the driver calls it, once it answers (not the tile's id, which means nothing).
        name: name || fallbackName(source.options),
        ...(name ? {} : { autoName: true as const }),
        ...(source.tile !== undefined ? { from: { dashboard: source.dashboard, ...(dashboardId === undefined ? {} : { dashboardId }), tile: source.tile, source: source.source ?? 'primary' } } : {}),
    };

    return { ok: true, config: { ...config, connections, values: [...config.values, value] }, signature };
}

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown) : value is string => typeof value === 'string' && value.trim() !== '';

/** A request's body as a source to log (`POST /api/hub/logging/source`), or what is wrong with it. */
export function parseDashboardSource(body: unknown) : DashboardSource | string {
    if (!isRecord(body) || !isText(body.dashboard) || !isRecord(body.connection) || !isText(body.connection.name) || !isText(body.connection.driver) || !isRecord(body.connection.config) || !isRecord(body.options)) {
        return 'A dashboard, its connection (name, driver, config) and the source\'s options are needed.';
    }

    for (const key of ['name', 'tile', 'source'] as const) {
        if (body[key] !== undefined && typeof body[key] !== 'string') {
            return `"${key}" must be a text.`;
        }
    }

    return {
        dashboard: body.dashboard,
        connectionName: body.connection.name,
        driver: body.connection.driver,
        config: body.connection.config,
        options: body.options,
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.tile === 'string' ? { tile: body.tile } : {}),
        ...(typeof body.source === 'string' ? { source: body.source } : {}),
    };
}

/**
 * Values logged with a tile's `history` before 2026-12-17 read their past, a series, which is no
 * number (demo-driver.md DM-18): they read their value now from then on, and are read again. Their
 * signature is the one without it, as for every value now; one that another value has already is
 * left out, as that one logs it.
 */
export function withValuesNow(config: LoggingConfig) : LoggingConfig {
    const withHistory = (value: LoggedValue) : boolean => Object.hasOwn(value.options, 'history');

    if (!config.values.some(withHistory)) {
        return config;
    }

    const signatures = new Set(config.values.filter((value) => !withHistory(value)).map((value) => value.signature));
    const values: LoggedValue[] = [];

    for (const value of config.values) {
        if (!withHistory(value)) {
            values.push(value);
            continue;
        }

        const connection = config.connections[value.connection];
        const options = valueNowOptions(value.options);
        const signature = (connection ? signatureOf(connection.driver, connection.config, options) : undefined) ?? value.signature;

        if (signatures.has(signature)) {
            continue;
        }

        const { notNumber: _notNumber, ...rest } = value;

        signatures.add(signature);
        values.push({ ...rest, signature, options });
    }

    return { ...config, values };
}

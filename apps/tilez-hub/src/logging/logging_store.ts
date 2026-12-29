import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { joinSecrets, splitSecrets, type Dashboard } from '@tilez/model';
import { renameFileSync, type SecretStore } from '@tilez/server-core';
import type { Keep } from './history.ts';
import type { InfluxTarget } from './influx.ts';

// What the hub's logger reads and where it came from (docs/specs/data-logging.md §4.1), in
// `logging.json` in the data folder. A connection taken from a dashboard follows that dashboard's
// connection, by the dashboard's id (hub-usability.md HB-19): its settings are taken again whenever
// the dashboard is saved. One whose dashboard was deleted, or that was taken out of it, is kept as
// logging's own, with where it came from (HB-22); so are those set up for logging alone. With
// CASA_SECRETS=store their credentials are kept apart, encrypted, as the dashboards' are (secrets.md
// SE-6), under a name no dashboard can have.

/** One of the logger's connections: a driver and its configuration, credentials included. */
export interface LoggedConnection {
    driver: string;
    /** As the logger uses it: the followed dashboard connection's, as that dashboard was last saved. */
    config: Record<string, unknown>;
    /** The dashboard connection it was taken from, by the dashboard's name now; to show it. */
    from?: { dashboard: string; connection: string };
    /** The dashboard connection it follows (HB-19): the dashboard by its id, the connection by its name there. */
    follows?: { dashboard: string; connection: string };
    /** Logging's own since its dashboard was deleted, or it was taken out of it (HB-22): when, and why. */
    kept?: { since: string; why: 'deleted' | 'removed' };
}

/** A logged value (DL-3): a source of one of the logger's connections, known by its signature (DL-2). */
export interface LoggedValue {
    signature: string;
    /** The logger's connection, by its id in `connections`. */
    connection: string;
    /** The source's options, as the driver takes them. */
    options: Record<string, unknown>;
    name: string;
    /** Its name is the hub's, not the admin's or a tile's title: the driver's labels replace it once it answers. */
    autoName?: true;
    unit?: string;
    /** As a value tile's (tiles.md TU-3), applied before the value is kept. */
    transform?: string;
    /** Turned off: not read. */
    off?: true;
    /** Its first reading gave no number (DL-9): not read. */
    notNumber?: true;
    /**
     * The dashboard's tile it was added from, if it was (DL-4); only to show it. The dashboard by its
     * name now, and by its id (hub-usability.md HB-5), which a value added before ids may not know.
     */
    from?: { dashboard: string; dashboardId?: string; tile: string; source: string };
}

export interface LoggingConfig {
    connections: Record<string, LoggedConnection>;
    values: LoggedValue[];
    keep: Keep;
    /** The InfluxDBs every value is written to too (DL-19). */
    influx: InfluxTarget[];
}

export const DEFAULT_LOGGING: LoggingConfig = {
    connections: {},
    values: [],
    keep: { rawDays: 30, rollupDays: 730 },
    influx: [],
};

export interface LoggingStore {
    read() : Promise<LoggingConfig>;
    write(config: LoggingConfig) : Promise<void>;
}

/** The secret store's name for the logger's credentials: no dashboard name starts with a dot. */
export const LOGGING_SECRETS = '.logging';

/** The configuration as connections a dashboard has, for the dashboards' secret functions. */
const asDashboard = (connections: Record<string, LoggedConnection>) : Dashboard => ({ connections }) as unknown as Dashboard;

/** An InfluxDB's credentials go with the connections', under a name and a "driver" of their own. */
const INFLUX_DRIVER = '.influx';
const INFLUX_SECRET_KEYS = ['password', 'token'];
const influxKey = (id: string) : string => `.influx-${id}`;

/** The connections and the InfluxDBs as one dashboard's connections, for splitting and joining their secrets. */
function withInflux(config: LoggingConfig) : Record<string, LoggedConnection> {
    return { ...config.connections, ...Object.fromEntries(config.influx.map((target) => [influxKey(target.id), { driver: INFLUX_DRIVER, config: { ...target } }])) };
}

/** The connections and InfluxDBs back from that shape. */
function withoutInflux(config: LoggingConfig, joined: Record<string, LoggedConnection>) : LoggingConfig {
    return {
        ...config,
        connections: Object.fromEntries(Object.entries(joined).filter(([, connection]) => connection.driver !== INFLUX_DRIVER)),
        influx: config.influx.map((target) => (joined[influxKey(target.id)]?.config as unknown as InfluxTarget | undefined) ?? target),
    };
}

function parse(text: string, file: string) : LoggingConfig {
    const json = JSON.parse(text) as Partial<LoggingConfig>;

    if (typeof json !== 'object' || json === null) {
        throw new Error(`${file} holds no logging configuration`);
    }

    return {
        connections: json.connections ?? {},
        values: json.values ?? [],
        keep: { ...DEFAULT_LOGGING.keep, ...json.keep },
        influx: json.influx ?? [],
    };
}

/**
 * `logging.json` in `dataDir`. With `secrets` and `secretKeysOf`, the credential fields are kept in
 * the secret store, and the file holds placeholders for them.
 */
export function createLoggingStore(dataDir: string, secrets?: { store: SecretStore; secretKeysOf: (driver: string) => readonly string[] }) : LoggingStore {
    const file = path.join(dataDir, 'logging.json');

    return {
        async read() {
            if (!existsSync(file)) {
                return structuredClone(DEFAULT_LOGGING);
            }

            const config = parse(readFileSync(file, 'utf8'), file);

            if (!secrets) {
                return config;
            }

            const joined = joinSecrets(asDashboard(withInflux(config)), await secrets.store.read(LOGGING_SECRETS));

            return withoutInflux(config, (joined as unknown as { connections: Record<string, LoggedConnection> }).connections);
        },

        async write(config) {
            let kept = config;

            if (secrets) {
                const secretKeysOf = (driver: string) : readonly string[] => (driver === INFLUX_DRIVER ? INFLUX_SECRET_KEYS : secrets.secretKeysOf(driver));
                const parts = splitSecrets(asDashboard(withInflux(config)), secretKeysOf);

                kept = withoutInflux(config, (parts.dashboard as unknown as { connections: Record<string, LoggedConnection> }).connections);
                await secrets.store.write(LOGGING_SECRETS, parts.values);
            }

            const temporary = `${file}.tmp`;

            mkdirSync(dataDir, { recursive: true });
            writeFileSync(temporary, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
            renameFileSync(temporary, file);
        },
    };
}

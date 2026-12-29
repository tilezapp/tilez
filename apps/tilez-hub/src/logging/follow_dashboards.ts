import { deepEqual } from '@tilez/util';
import type { LoggedConnection, LoggingConfig } from './logging_store.ts';

// Logging's connections follow the dashboard connections they were taken from (docs/specs/
// hub-usability.md HB-19): when the dashboard is saved, they take its connection's settings again, so
// that a token renewed in the dashboard reaches logging. When the dashboard is deleted, or the
// connection is taken out of it (or renamed there), the one logging has is kept as logging's own,
// with when and why (HB-22): logging goes on through it. The values taken from a dashboard say its
// name as it is now (HB-5). Each function gives the configuration back as it was, the same object,
// when nothing changed.

/** A dashboard of the hub, with its connections as its file has them, credentials included. */
export interface DashboardConnections {
    id: string;
    name: string;
    connections: Readonly<Record<string, { driver: string; config: Record<string, unknown> }>>;
}

/** The connections of a dashboard's file, none when it has none; undefined when it is not JSON, as then nothing can be told of them. */
export function connectionsOf(text: string) : DashboardConnections['connections'] | undefined {
    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch {
        return undefined;
    }

    const connections = typeof parsed === 'object' && parsed !== null ? (parsed as { connections?: unknown }).connections : undefined;

    if (typeof connections !== 'object' || connections === null) {
        return {};
    }

    return Object.fromEntries(
        Object.entries(connections as Record<string, { driver?: unknown; config?: unknown }>)
            .filter(([, connection]) => typeof connection?.driver === 'string' && typeof connection.config === 'object' && connection.config !== null)
            .map(([name, connection]) => [name, { driver: connection.driver as string, config: connection.config as Record<string, unknown> }]),
    );
}

/** The configuration with each connection changed by `edit`, which gives it back unchanged when it has nothing to do. */
function withEach(config: LoggingConfig, edit: (connection: LoggedConnection) => LoggedConnection) : LoggingConfig {
    let changed = false;
    const connections: Record<string, LoggedConnection> = {};

    for (const [id, connection] of Object.entries(config.connections)) {
        const next = edit(connection);

        changed ||= next !== connection;
        connections[id] = next;
    }

    return changed ? { ...config, connections } : config;
}

/** The values taken from the dashboard `id` say its name `name`. */
function withValuesNamed(config: LoggingConfig, id: string, name: string) : LoggingConfig {
    let changed = false;

    const values = config.values.map((value) => {
        if (value.from?.dashboardId !== id || value.from.dashboard === name) {
            return value;
        }

        changed = true;

        return { ...value, from: { ...value.from, dashboard: name } };
    });

    return changed ? { ...config, values } : config;
}

/** Logging's own from now on: no longer following, and why. */
function kept(connection: LoggedConnection, why: 'deleted' | 'removed', now: Date) : LoggedConnection {
    const { follows: _follows, ...own } = connection;

    return { ...own, kept: { since: now.toISOString(), why } };
}

/** After `dashboard` was saved: the connections following it take its settings, or are kept when it no longer has theirs. */
export function followSaved(config: LoggingConfig, dashboard: DashboardConnections, now: Date) : LoggingConfig {
    const next = withEach(config, (connection) => {
        if (connection.follows?.dashboard !== dashboard.id) {
            return connection;
        }

        const followed = dashboard.connections[connection.follows.connection];

        // Gone from it, or another kind of connection under that name: what logging has goes on.
        if (!followed || followed.driver !== connection.driver) {
            return kept(connection, 'removed', now);
        }

        const from = { dashboard: dashboard.name, connection: connection.follows.connection };

        if (deepEqual(followed.config, connection.config) && deepEqual(from, connection.from)) {
            return connection;
        }

        return { ...connection, config: { ...followed.config }, from };
    });

    return withValuesNamed(next, dashboard.id, dashboard.name);
}

/** After the dashboard was renamed: the connections following it, and the values taken from it, say its new name. */
export function followRenamed(config: LoggingConfig, id: string, to: string) : LoggingConfig {
    const renamed = withEach(config, (connection) => (connection.follows?.dashboard === id && connection.from && connection.from.dashboard !== to ? { ...connection, from: { ...connection.from, dashboard: to } } : connection));

    return withValuesNamed(renamed, id, to);
}

/** After the dashboard was deleted: the connections following it are logging's own. */
export function followDeleted(config: LoggingConfig, id: string, now: Date) : LoggingConfig {
    return withEach(config, (connection) => (connection.follows?.dashboard === id ? kept(connection, 'deleted', now) : connection));
}

/**
 * At the hub's start, logging follows the dashboards as they are now: they may have changed while it
 * was down (a backup put back, a file copied in). Connections copied from a dashboard before they
 * followed it, and values taken from one before they knew its id (logging.json from before HB-19),
 * find it by its name; then each dashboard is followed as after a save, and the connections following
 * one that is gone are kept. `listed`: the ids of all the hub's dashboards, those whose file is not
 * JSON too, which are left as they are; undefined when not all of them are known, and then none is
 * taken as gone.
 */
export function followAtStart(config: LoggingConfig, dashboards: readonly DashboardConnections[], listed: ReadonlySet<string> | undefined, now: Date) : LoggingConfig {
    let next = valuesWithIds(followCopies(config, dashboards), dashboards);

    for (const dashboard of dashboards) {
        next = followSaved(next, dashboard, now);
    }

    if (!listed) {
        return next;
    }

    const gone = new Set(Object.values(next.connections).flatMap((connection) => (connection.follows && !listed.has(connection.follows.dashboard) ? [connection.follows.dashboard] : [])));

    for (const id of gone) {
        next = followDeleted(next, id, now);
    }

    return next;
}

/** Values taken from a dashboard before they knew its id learn it from the dashboard of their name, if there is one. */
function valuesWithIds(config: LoggingConfig, dashboards: readonly DashboardConnections[]) : LoggingConfig {
    let changed = false;

    const values = config.values.map((value) => {
        const { from } = value;

        if (!from || from.dashboardId !== undefined) {
            return value;
        }

        const dashboard = dashboards.find((entry) => entry.name === from.dashboard);

        if (!dashboard) {
            return value;
        }

        changed = true;

        return { ...value, from: { ...from, dashboardId: dashboard.id } };
    });

    return changed ? { ...config, values } : config;
}

/**
 * Connections copied from a dashboard before they followed it: those whose dashboard still has that
 * connection follow it from now on, taking its settings; the others stay logging's own, as they were.
 */
function followCopies(config: LoggingConfig, dashboards: readonly DashboardConnections[]) : LoggingConfig {
    return withEach(config, (connection) => {
        if (connection.follows || connection.kept || !connection.from) {
            return connection;
        }

        const { dashboard: name, connection: connectionName } = connection.from;
        const dashboard = dashboards.find((entry) => entry.name === name);
        const followed = dashboard?.connections[connectionName];

        if (!dashboard || !followed || followed.driver !== connection.driver) {
            return connection;
        }

        return { ...connection, config: { ...followed.config }, follows: { dashboard: dashboard.id, connection: connectionName } };
    });
}

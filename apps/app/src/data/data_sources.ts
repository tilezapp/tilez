import type { DataSource as DriverSource } from '@tilez/driver-sdk';
import { historyAsked, historyOptionsOf, type HistorySettings } from '@tilez/drivers/history';
import { signatureOf } from '@tilez/drivers/signature';
import { HUB_HISTORY_CONNECTION, HUB_SPARKLINE_SOURCE, OWN_SPARKLINE_SOURCE, PRIMARY_SOURCE, hubSeriesSource, tilesOf, type Connection, type Dashboard, type DataSource, type Tile } from '@tilez/model';

// The data sources of the dashboard, as the drivers see them: one per named source of each tile,
// with the id `<tile id>/<source name>`, unique in the dashboard (a dashboard reuses source names
// across tiles, such as the Solar screen's `today` and `yesterday`).

/** The connection a sparkline from the hub reads through (DL-21): the device's own hub, nothing to set. */
const HUB_HISTORY: Connection = { driver: 'tilez-hub', config: {} };

/** A dashboard's connection by its name, the one the app adds for sparklines from the hub included. */
export function connectionOf(dashboard: Dashboard, name: string) : Connection | undefined {
    return dashboard.connections[name] ?? (name === HUB_HISTORY_CONNECTION ? HUB_HISTORY : undefined);
}

/**
 * What a history from the hub asks the hub (data-logging.md DL-21, DL-29): the history of one of
 * the tile's sources, by its signature, over the period, one value per interval of the grouping
 * (one fitting the period when it gives none), by the function.
 */
function hubHistoryOf(dashboard: Dashboard, definition: DataSource | undefined, settings: HistorySettings) : Record<string, unknown> | undefined {
    const connection = definition ? dashboard.connections[definition.connection] : undefined;
    const signature = definition && connection ? signatureOf(connection.driver, connection.config, definition.params) : undefined;

    if (signature === undefined) {
        return undefined;
    }

    return { value: signature, ...historyAsked(settings) };
}

/**
 * The history of a value tile's sparkline, where its data source gives the value now and its
 * connection keeps the past (an InfluxDB, a hub's history; tiles.md SP-14): the same source, asked
 * for its history. Undefined where there is none, and where the source gives a list already.
 */
export function ownHistoryOf(dashboard: Dashboard, tile: Tile) : { connection: string; options: Record<string, unknown> } | undefined {
    if (tile.type !== 'value' || !tile.options.sparkline || tile.options.sparkline.fromHub === true) {
        return undefined;
    }

    const definition = tile.dataSources[tile.options.sparkline.source ?? tile.options.source ?? PRIMARY_SOURCE];
    const connection = definition ? dashboard.connections[definition.connection] : undefined;
    const options = definition && connection ? historyOptionsOf(connection.driver, definition.params, tile.options.sparkline) : undefined;

    return definition && options ? { connection: definition.connection, options } : undefined;
}

/**
 * The histories from the hub a tile reads, by the name of the source the app adds for each: a value
 * tile's sparkline (the value's own source, DL-21), and a graph's series (each its own, DL-29).
 */
function hubHistoriesOf(dashboard: Dashboard, tile: Tile) : [string, Record<string, unknown>][] {
    const histories: [string, Record<string, unknown> | undefined][] = [];

    if (tile.type === 'value' && tile.options.sparkline?.fromHub === true) {
        histories.push([HUB_SPARKLINE_SOURCE, hubHistoryOf(dashboard, tile.dataSources[tile.options.source ?? PRIMARY_SOURCE], tile.options.sparkline)]);
    }

    if (tile.type === 'graph') {
        for (const [index, series] of tile.options.graph.series.entries()) {
            if (series.fromHub === true) {
                histories.push([hubSeriesSource(index), hubHistoryOf(dashboard, tile.dataSources[series.source], series)]);
            }
        }
    }

    return histories.filter((entry): entry is [string, Record<string, unknown>] => entry[1] !== undefined);
}

/** One data source of one tile, bound to one connection. */
export interface SourceRef {
    readonly connection: string;
    /** What the driver sees: the source's params, its refresh interval, and a unique id. */
    readonly source: DriverSource;
    /** A history the app adds for a sparkline: the tile shows its value whether or not it comes. */
    readonly isAdded?: true;
}

export interface TileSources {
    readonly byName: ReadonlyMap<string, SourceRef>;
    readonly all: readonly SourceRef[];
}

export interface DashboardSources {
    /** By tile id, so that a tile moved in edit mode (a new object) keeps its sources. */
    readonly tiles: ReadonlyMap<string, TileSources>;
    readonly byConnection: ReadonlyMap<string, readonly DriverSource[]>;
}

export function collectSources(dashboard: Dashboard) : DashboardSources {
    const tiles = new Map<string, TileSources>();
    const byConnection = new Map<string, DriverSource[]>();

    for (const screen of dashboard.screens) {
        for (const tile of tilesOf(screen)) {
            const byName = new Map<string, SourceRef>();
            for (const [name, definition] of Object.entries(tile.dataSources)) {
                const source: DriverSource = {
                    ...definition.params,
                    id: `${tile.id}/${name}`,
                    ...(definition.refreshInterval !== undefined ? { refreshInterval: definition.refreshInterval } : {}),
                };
                byName.set(name, { connection: definition.connection, source });
                const list = byConnection.get(definition.connection) ?? [];
                list.push(source);
                byConnection.set(definition.connection, list);
            }

            const own = ownHistoryOf(dashboard, tile);
            const added = [
                ...hubHistoriesOf(dashboard, tile).map(([name, options]) => ({ name, connection: HUB_HISTORY_CONNECTION, options })),
                ...(own ? [{ name: OWN_SPARKLINE_SOURCE, ...own }] : []),
            ];

            for (const { name, connection, options } of added) {
                const source: DriverSource = { ...options, id: `${tile.id}/${name}` };
                const list = byConnection.get(connection) ?? [];

                byName.set(name, { connection, source, isAdded: true });
                list.push(source);
                byConnection.set(connection, list);
            }

            tiles.set(tile.id, { byName, all: [...byName.values()] });
        }
    }

    return { tiles, byConnection };
}

/**
 * What the drivers are started from, as a key: the connections and every source the app collects,
 * those it adds for sparklines included, so that a change to one (a sparkline's period,
 * grouping or function; the owner, 2026-11-14: editing them changed nothing on the tile)
 * restarts them. Sorted: a change of places or order in edit mode leaves it the same, so the data
 * keeps running through a save.
 */
export function sourcesKey(dashboard: Dashboard) : string {
    const byId = (left: DriverSource, right: DriverSource) : number => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    const sources = [...collectSources(dashboard).byConnection]
        .map(([connection, list]) : [string, DriverSource[]] => [connection, [...list].sort(byId)])
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    return JSON.stringify([dashboard.connections, sources]);
}

/** The tile's source with this name; undefined for no name or an unknown one. */
export function resolveSource(sources: TileSources | undefined, name: string | undefined) : SourceRef | undefined {
    return name === undefined ? undefined : sources?.byName.get(name);
}

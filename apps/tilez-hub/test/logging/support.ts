import { parseDashboard, PRIMARY_SOURCE, tilesOf, type Dashboard } from '@tilez/model';
import { withSource } from '../../src/logging/dashboard_values.ts';
import type { LoggingConfig } from '../../src/logging/logging_store.ts';

// Dashboards for the logging tests, with made-up hosts and credentials.

const layout = { x: 1, y: 1, width: 2, height: 2 };

export interface TileSpec {
    id: string;
    label?: string;
    sources: Record<string, { connection: string; params: Record<string, unknown> }>;
}

/** A dashboard file's text with these connections and value tiles. */
export function dashboardText(connections: Record<string, { driver: string; config: Record<string, unknown> }>, tiles: TileSpec[]) : string {
    const file = {
        schemaVersion: 4,
        grid: { columns: 8 },
        connections,
        screens: [
            {
                name: 'Main',
                tiles: tiles.map((tile, index) => ({
                    id: tile.id,
                    type: 'value',
                    layout: { ...layout, x: 1 + index },
                    ...(tile.label ? { label: tile.label } : {}),
                    dataSources: tile.sources,
                })),
            },
        ],
    };

    return `${JSON.stringify(file, null, 2)}\n`;
}

export function dashboardOf(text: string) : Dashboard {
    const parsed = parseDashboard(text);

    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

export const HUBITAT = { driver: 'hubitat', config: { host: '10.0.0.20', appId: 12, token: 'made-up-token' } };
export const ANNA = { driver: 'anna', config: { host: '10.0.0.3', username: 'smile', password: 'made-up-id' } };

/**
 * The configuration with every value of the dashboard logged, each as its tile's source would be
 * (DL-27), named after its tile: how a hub logged dashboards by itself before issue #49 (DL-4),
 * and what many tests start from.
 */
export function withDashboardValues(config: LoggingConfig, dashboardName: string, dashboard: Dashboard) : LoggingConfig {
    let next = config;

    for (const screen of dashboard.screens) {
        for (const tile of tilesOf(screen)) {
            const sourceNames = Object.keys(tile.dataSources);

            for (const [sourceName, definition] of Object.entries(tile.dataSources)) {
                const connection = dashboard.connections[definition.connection];
                const title = tile.label?.trim();

                if (!connection) {
                    continue;
                }

                const logged = withSource(next, {
                    dashboard: dashboardName,
                    connectionName: definition.connection,
                    driver: connection.driver,
                    config: connection.config,
                    options: definition.params,
                    ...(title ? { name: sourceNames.length > 1 || sourceName !== PRIMARY_SOURCE ? `${title} – ${sourceName}` : title } : {}),
                    tile: tile.id,
                    source: sourceName,
                });

                if (logged.ok) {
                    next = logged.config;
                }
            }
        }
    }

    return next;
}

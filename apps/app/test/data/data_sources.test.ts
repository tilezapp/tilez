import { describe, expect, it } from 'vitest';
import { signatureOf } from '@tilez/drivers/signature';
import { HUB_HISTORY_CONNECTION, HUB_SPARKLINE_SOURCE, OWN_SPARKLINE_SOURCE, hubSeriesSource, parseDashboard, type Dashboard } from '@tilez/model';
import { collectSources, connectionOf, sourcesKey } from '../../src/data/data_sources.ts';
import { tileStatusOf } from '../../src/data/live_data.ts';

// A value tile's sparkline from the hub (data-logging.md DL-21): a source of the app's own, on the
// history driver's connection, asking for the value's history by its source's signature.

const HUBITAT = { driver: 'hubitat', config: { host: '10.0.0.20', appId: 12, token: 'made-up-token' } };
const KITCHEN = { device: '7', attribute: 'temperature' };

function dashboardWith(sparkline: Record<string, unknown> | undefined) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({
        schemaVersion: 4,
        grid: { columns: 8 },
        connections: { Hubitat: HUBITAT },
        screens: [{ name: 'Main', tiles: [{ id: 'kitchen', type: 'value', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSources: { primary: { connection: 'Hubitat', params: KITCHEN } }, options: sparkline ? { sparkline } : {} }] }],
    }));

    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

describe('a sparkline from the hub (data-logging DL-21)', () => {
    it("reads the value's history from the hub, by its source's signature", () => {
        const dashboard = dashboardWith({ fromHub: true, period: '7d' });
        const { tiles, byConnection } = collectSources(dashboard);

        expect(tiles.get('kitchen')?.byName.get(HUB_SPARKLINE_SOURCE)).toEqual({
            connection: HUB_HISTORY_CONNECTION,
            source: { value: signatureOf('hubitat', HUBITAT.config, KITCHEN), period: '7d', grouping: '30m', id: `kitchen/${HUB_SPARKLINE_SOURCE}` },
            isAdded: true,
        });
        expect(byConnection.get(HUB_HISTORY_CONNECTION)).toHaveLength(1);
        expect(connectionOf(dashboard, HUB_HISTORY_CONNECTION)).toEqual({ driver: 'tilez-hub', config: {} });
    });

    it('reads the last 24 hours when it gives no period, and nothing from the hub without it', () => {
        expect(collectSources(dashboardWith({ fromHub: true })).tiles.get('kitchen')?.byName.get(HUB_SPARKLINE_SOURCE)?.source).toMatchObject({ period: '24h', grouping: '5m' });
        expect(collectSources(dashboardWith({})).byConnection.has(HUB_HISTORY_CONNECTION)).toBe(false);
        expect(connectionOf(dashboardWith(undefined), 'nothing')).toBeUndefined();
    });

    it('groups by its own interval and function, or by one that fits its period', () => {
        const sourceOf = (sparkline: Record<string, unknown>) : Record<string, unknown> | undefined => collectSources(dashboardWith({ fromHub: true, ...sparkline })).tiles.get('kitchen')?.byName.get(HUB_SPARKLINE_SOURCE)?.source;

        expect(sourceOf({ period: '7d', grouping: '15m', func: 'max' })).toMatchObject({ period: '7d', grouping: '15m', func: 'max' });
        expect(sourceOf({ period: '1h' })).toMatchObject({ grouping: '1m' });
        expect(sourceOf({ period: '30d' })).toMatchObject({ grouping: '2h' });
        expect(sourceOf({ period: '24h', grouping: ' ' })).toMatchObject({ grouping: '5m' });
        expect(sourceOf({ period: '24h' })).not.toHaveProperty('func');
    });

    it('restarts the drivers when its settings change, not when its look does', () => {
        const key = sourcesKey(dashboardWith({ fromHub: true, period: '24h' }));

        expect(sourcesKey(dashboardWith({ fromHub: true, period: '7d' }))).not.toBe(key);
        expect(sourcesKey(dashboardWith({ fromHub: true, period: '24h', grouping: '15m' }))).not.toBe(key);
        expect(sourcesKey(dashboardWith({ fromHub: true, period: '24h', func: 'max' }))).not.toBe(key);
        expect(sourcesKey(dashboardWith({}))).not.toBe(key);
        expect(sourcesKey(dashboardWith({ fromHub: true, period: '24h', color: '#ff0000', fill: false }))).toBe(key);
    });
});

describe("a graph's series from the hub (data-logging DL-29)", () => {
    const humidity = { device: '7', attribute: 'humidity' };

    function graphWith(series: Record<string, unknown>[]) : Dashboard {
        const parsed = parseDashboard(JSON.stringify({
            schemaVersion: 4,
            grid: { columns: 8 },
            connections: { Hubitat: HUBITAT },
            screens: [{
                name: 'Main',
                tiles: [{
                    id: 'climate',
                    type: 'graph',
                    layout: { x: 1, y: 1, width: 4, height: 2 },
                    dataSources: { temperature: { connection: 'Hubitat', params: KITCHEN }, humidity: { connection: 'Hubitat', params: humidity } },
                    options: { graph: { series } },
                }],
            }],
        }));

        if (!parsed.ok) {
            throw new Error(parsed.issues.join('; '));
        }

        return parsed.dashboard;
    }

    it("reads each series' history from the hub by its place, with its own period, grouping and function", () => {
        const { tiles, byConnection } = collectSources(graphWith([
            { source: 'temperature', fromHub: true, period: '7d', func: 'max' },
            { source: 'humidity' },
            { source: 'humidity', fromHub: true },
        ]));
        const byName = tiles.get('climate')?.byName;

        expect(byName?.get(hubSeriesSource(0))).toEqual({
            connection: HUB_HISTORY_CONNECTION,
            source: { value: signatureOf('hubitat', HUBITAT.config, KITCHEN), period: '7d', grouping: '30m', func: 'max', id: `climate/${hubSeriesSource(0)}` },
            isAdded: true,
        });
        expect(byName?.has(hubSeriesSource(1))).toBe(false);
        expect(byName?.get(hubSeriesSource(2))?.source).toMatchObject({ value: signatureOf('hubitat', HUBITAT.config, humidity), period: '24h', grouping: '5m' });
        // The tile's own sources are read as before.
        expect(byName?.get('humidity')?.connection).toBe('Hubitat');
        expect(byConnection.get(HUB_HISTORY_CONNECTION)).toHaveLength(2);
    });

    it('reads nothing from the hub without it', () => {
        expect(collectSources(graphWith([{ source: 'temperature' }])).byConnection.has(HUB_HISTORY_CONNECTION)).toBe(false);
    });
});

describe("a trend from the value's own connection (tiles.md SP-14)", () => {
    const INFLUX = { driver: 'influx', config: { url: 'http://influx.test:8086', database: 'home' } };
    const POWER = { measurement: 'power', field: 'value' };

    function influxTile(sparkline: Record<string, unknown> | undefined, params: Record<string, unknown> = POWER) : Dashboard {
        const parsed = parseDashboard(JSON.stringify({
            schemaVersion: 4,
            grid: { columns: 8 },
            connections: { Influx: INFLUX, Hubitat: HUBITAT },
            screens: [{ name: 'Main', tiles: [{ id: 'power', type: 'value', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSources: { primary: { connection: 'Influx', params } }, options: sparkline ? { sparkline } : {} }] }],
        }));

        if (!parsed.ok) {
            throw new Error(parsed.issues.join('; '));
        }

        return parsed.dashboard;
    }

    const trendOf = (dashboard: Dashboard) => collectSources(dashboard).tiles.get('power')?.byName.get(OWN_SPARKLINE_SOURCE);

    it('reads the last 24 hours beside the value, which stays as it is', () => {
        const { tiles, byConnection } = collectSources(influxTile({}));

        expect(tiles.get('power')?.byName.get(OWN_SPARKLINE_SOURCE)).toEqual({ connection: 'Influx', source: { ...POWER, period: '24h', grouping: '5m', id: `power/${OWN_SPARKLINE_SOURCE}` }, isAdded: true });
        expect(tiles.get('power')?.byName.get('primary')?.source).toEqual({ ...POWER, id: 'power/primary' });
        expect(byConnection.get('Influx')).toHaveLength(2);
        expect(trendOf(influxTile({ period: '7d' }))?.source).toMatchObject({ period: '7d', grouping: '30m' });
    });

    it('adds nothing without a trend, for one from the hub, for a list, and where no history is kept', () => {
        expect(trendOf(influxTile(undefined))).toBeUndefined();
        expect(trendOf(influxTile({ fromHub: true }))).toBeUndefined();
        expect(trendOf(influxTile({}, { ...POWER, period: '24h', grouping: '1h' }))).toBeUndefined();
        expect(collectSources(dashboardWith({})).tiles.get('kitchen')?.byName.has(OWN_SPARKLINE_SOURCE)).toBe(false);
    });

    it('does not make the tile fail when its history does', () => {
        const { all } = collectSources(influxTile({})).tiles.get('power')!;

        expect(tileStatusOf(all, (ref) => (ref.isAdded ? { status: 'failed', failure: 'no answer' } : { status: 'ok', failure: undefined }) as never)).toEqual({ status: 'ok', failures: [] });
    });
});

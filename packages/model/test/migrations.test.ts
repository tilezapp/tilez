import { describe, expect, it } from 'vitest';
import { compile } from '@tilez/layout';
import { transformWithConversion } from '../src/migrations.ts';
import { SCHEMA_VERSION, tilesOf } from '../src/dashboard.ts';
import { parseDashboard, schemaVersionOf } from '../src/parse.ts';
import { migrateDashboardText } from '../src/write.ts';

const layout = { x: 1, y: 1, width: 4, height: 4 };

function version1(tiles: unknown[]) : string {
    return JSON.stringify({
        schemaVersion: 1,
        connections: { influx: { driver: 'influx', config: { url: 'http://influx.test' } } },
        screens: [{ name: 'Main', tiles }],
    });
}

describe('migration to schema version 2: units are text (tiles spec TU-4)', () => {
    it('keeps a value tile\'s first unit as text, and moves its conversion into the transform', () => {
        const result = parseDashboard(version1([
            {
                type: 'value',
                layout,
                dataSources: { primary: { connection: 'influx', unit: 'F', params: { query: 'a' } } },
                options: { numberFormat: '0.0', units: [{ convertTo: 'C', text: '°C' }, { convertTo: 'F', text: '°F' }] },
            },
            {
                type: 'value',
                layout,
                dataSources: { primary: { connection: 'influx', unit: 'km', params: { query: 'b' } } },
                options: { transform: 'value/1000', units: [{ convertTo: 'mi', text: ' mi' }] },
            },
            // No source unit: version 1 converted nothing, and showed the text.
            { type: 'value', layout, dataSources: { primary: { connection: 'influx', params: { query: 'c' } } }, options: { units: [{ convertTo: 'C', text: '°C' }] } },
            // A gauge never converted.
            { type: 'value', layout, dataSources: { primary: { connection: 'influx', unit: 'F', params: { query: 'd' } } }, options: { units: [{ convertTo: 'C', text: '°' }], gauge: { max: 40 } } },
            { type: 'value', layout, dataSources: { primary: { connection: 'influx', params: { query: 'e' } } }, options: {} },
        ]));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        const tiles = tilesOf(result.dashboard.screens[0]!);
        expect(tiles[0]).toMatchObject({ options: { unit: '°C', transform: 'ftoc(value)' }, dataSources: { primary: { connection: 'influx', params: { query: 'a' } } } });
        expect(tiles[0]!.dataSources.primary).not.toHaveProperty('unit');
        expect(tiles[0]!.options).not.toHaveProperty('units');
        expect(tiles[1]).toMatchObject({ options: { unit: ' mi', transform: '(value/1000)*0.6213711922' } });
        expect(tiles[2]!.options).toMatchObject({ unit: '°C' });
        expect(tiles[2]!.options).not.toHaveProperty('transform');
        expect(tiles[3]!.options).toMatchObject({ unit: '°' });
        expect(tiles[3]!.options).not.toHaveProperty('transform');
        expect(tiles[4]!.options).toMatchObject({ unit: '' });
    });

    it('reads the unit from the short form dataSource too, and drops it there', () => {
        const result = parseDashboard(version1([
            { type: 'value', layout, dataSource: { connection: 'influx', unit: 'C', params: { query: 'a' } }, options: { units: [{ convertTo: 'F', text: '°F' }] } },
        ]));

        expect(result.ok && tilesOf(result.dashboard.screens[0]!)[0]).toMatchObject({ options: { unit: '°F', transform: 'ctof(value)' }, dataSources: { primary: { connection: 'influx' } } });
        expect(result.ok && tilesOf(result.dashboard.screens[0]!)[0]!.dataSources.primary).not.toHaveProperty('unit');
    });

    it('moves a table cell\'s conversion into its transform', () => {
        const result = parseDashboard(version1([{
            type: 'table',
            layout,
            dataSources: { office: { connection: 'influx', unit: 'C', params: { query: 'a' } } },
            options: { columns: [{ label: 'Room' }, { label: 'Temp' }], rows: [['Office', { source: 'office', numberFormat: '0.0', unit: 'F' }]] },
        }]));

        expect(result.ok && tilesOf(result.dashboard.screens[0]!)[0]!.options).toMatchObject({ rows: [['Office', { source: 'office', transform: 'ctof(value)' }]] });
    });

    it('writes conversions that give what version 1 showed', () => {
        const cases: [string | undefined, string, string, number, number][] = [
            [undefined, 'F', 'C', 79.5, 26.3889],
            [undefined, 'c', 'f', 26.4, 79.52],
            [undefined, 'C', 'K', 0, 273.15],
            [undefined, 'K', 'F', 273.15, 32],
            ['value*2', 'F', 'K', 16, 273.15],
            [undefined, 'mi', 'km', 1, 1.609344],
            ['value/2', 'kmh', 'ms', 72, 10],
        ];
        for (const [transform, from, to, value, expected] of cases) {
            const written = transformWithConversion(transform, from, to);
            expect(typeof written, `${from} to ${to}`).toBe('string');
            expect(compile(written as string).evaluate({ value }), `${written}`).toBeCloseTo(expected, 3);
        }
    });

    it('leaves the transform where nothing was converted, and says where version 1 could not convert', () => {
        expect(transformWithConversion('value/1000', 'W', 'W')).toBe('value/1000');
        expect(transformWithConversion(undefined, undefined, 'C')).toBeUndefined();
        expect(transformWithConversion(undefined, 'W', 'kW')).toBeNull();
        expect(transformWithConversion(undefined, 'm', 'C')).toBeNull();
    });
});

describe('migration to schema version 3: colors become the style (dashboard-editor §5.9, issue #12)', () => {
    it("moves a tile's and a group's colors into their style, and the dashboard's tileColors into its first tile style", () => {
        const result = parseDashboard(JSON.stringify({
            schemaVersion: 2,
            tileColors: { background: '#202020', border: 'none' },
            screens: [{
                name: 'Main',
                tiles: [
                    { type: 'group', label: 'Box', layout, colors: { border: '#3a3a3a' } },
                    { type: 'value', label: 'Power', layout, colors: { title: '#ff0000' } },
                    { type: 'group', label: 'Plain', layout },
                ],
            }],
        }));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        expect(result.dashboard.tileStyles).toEqual([{ style: { background: '#202020', border: 'none' }, options: {} }]);
        expect(result.dashboard.screens[0]!.tiles.map((tile) => tile.style)).toEqual([{ border: '#3a3a3a' }, { title: '#ff0000' }, undefined]);
    });
});

describe("migration to schema version 4: a value tile's graph becomes its sparkline (tiles spec SP-8, issue #13)", () => {
    it("keeps the first series' source and color and the line width, and drops the rest", () => {
        const value = (name: string, options: Record<string, unknown>) : Record<string, unknown> => ({
            type: 'value',
            label: name,
            layout,
            dataSources: { primary: { connection: 'influx', params: { query: 'a' } }, history: { connection: 'influx', params: { query: 'b' } } },
            options,
        });
        const result = parseDashboard(JSON.stringify({
            schemaVersion: 3,
            connections: { influx: { driver: 'influx', config: { url: 'http://influx.test' } } },
            screens: [{
                name: 'Main',
                tiles: [
                    value('Own', { graph: { type: 'line', lineWidth: 3, series: [{ source: 'history' }] } }),
                    value('Same', { graph: { series: [{ source: 'primary', color: '#FFFFFF' }] } }),
                    value('Many', { graph: { type: 'bar', series: [{ source: 'history', color: '#ff0000', cumulative: true, label: 'x' }, { source: 'primary' }] } }),
                    value('None', {}),
                ],
            }],
        }));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        const options = result.dashboard.screens[0]!.tiles.map((tile) => (tile.type === 'value' ? tile.options : undefined));
        expect(options.map((each) => each?.sparkline)).toEqual([
            { source: 'history', color: '#ffffff', lineWidth: 3, fill: false, placement: 'below' },
            { color: '#ffffff', lineWidth: 1, fill: false, placement: 'below' },
            { source: 'history', color: '#ff0000', lineWidth: 1, fill: false, placement: 'below' },
            undefined,
        ]);
        expect(options.some((each) => each && 'graph' in each)).toBe(false);
    });
});

describe('migrateDashboardText (server-admin A-12)', () => {
    it('writes the migrated file in its own indentation, and leaves a current one as it is', () => {
        const old = `${JSON.stringify(JSON.parse(version1([{ type: 'value', layout, dataSources: { primary: { connection: 'influx', unit: 'F', params: {} } }, options: { units: [{ text: '°C', convertTo: 'C' }] } }])), null, '\t')}\n`;
        const result = migrateDashboardText(old);
        expect(result).toMatchObject({ ok: true, from: 1, to: SCHEMA_VERSION });
        if (!result.ok) {
            return;
        }

        expect(result.text.startsWith(`{\n\t"schemaVersion": ${SCHEMA_VERSION},`)).toBe(true);
        expect(result.text.endsWith('}\n')).toBe(true);
        expect(schemaVersionOf(result.text)).toBe(SCHEMA_VERSION);
        expect(migrateDashboardText(result.text)).toEqual({ ok: true, text: result.text, from: SCHEMA_VERSION, to: SCHEMA_VERSION });
    });

    it('refuses what is not a dashboard, or a newer one', () => {
        expect(migrateDashboardText('{"schemaVersion":1,')).toMatchObject({ ok: false, issues: [expect.stringContaining('not JSON')] });
        expect(migrateDashboardText('[]')).toEqual({ ok: false, issues: ['not a JSON object'] });
        expect(migrateDashboardText('{"schemaVersion":9,"screens":[]}')).toMatchObject({ ok: false, issues: [expect.stringContaining('newer')] });
        expect(migrateDashboardText('{"schemaVersion":1,"screens":[]}')).toMatchObject({ ok: false });
        expect(schemaVersionOf('{"screens":[]}')).toBeUndefined();
        expect(schemaVersionOf('nope')).toBeUndefined();
    });
});

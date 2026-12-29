import { describe, expect, it } from 'vitest';
import { ActionOptionsSchema, GraphOptionsSchema, ThermostatOptionsSchema, sourcesNamed, tileOptionsJsonSchema, type Dashboard } from '../src/dashboard.ts';
import { parseDashboard } from '../src/parse.ts';
import { migrateDashboardText, tileFileForm, withoutDefaults, writeDashboard } from '../src/write.ts';

/** A file with the short forms and a group holding a tile (as Phase 2 T7 wrote it), ids on some tiles only. */
const FILE = `${JSON.stringify(
    {
        schemaVersion: 1,
        connections: { hub: { driver: 'hubitat', config: { url: 'http://hub.test', token: 'tok' } } },
        grid: { columns: 4 },
        screens: [
            {
                name: 'Main',
                icon: 'home',
                tiles: [
                    { type: 'light', label: 'Hall', layout: { x: 1, y: 1, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '7' } } },
                    { type: 'switch', id: 'fan', layout: { x: 3, y: 1, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '8' } } },
                    {
                        type: 'group',
                        label: 'Upstairs',
                        layout: { x: 1, y: 2, width: 4, height: 2 },
                        tiles: [{ type: 'light', layout: { x: 1, y: 1, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '9' } } }],
                    },
                ],
            },
        ],
    },
    null,
    4,
)}\n`;

function parsed(text: string) : Dashboard {
    const result = parseDashboard(text);
    if (!result.ok) {
        throw new Error(result.issues.join('; '));
    }

    return result.dashboard;
}

describe('writeDashboard', () => {
    it('writes ids and new places, and keeps the short forms', () => {
        const dashboard = parsed(FILE);
        const [hall, fan, group, upstairs] = dashboard.screens[0]!.tiles;
        const edited: Dashboard = {
            ...dashboard,
            screens: [{ ...dashboard.screens[0]!, tiles: [fan!, { ...hall!, layout: { x: 1, y: 4, width: 4, height: 1 } }, group!, upstairs!] }],
        };

        const written = JSON.parse(writeDashboard(FILE, edited));
        const tiles = written.screens[0].tiles;

        expect(tiles.map((tile: { id: string }) => tile.id)).toEqual(['fan', 'screen1-tile1', 'screen1-tile3', 'screen1-tile3-tile1']);
        expect(tiles[1]).toEqual({
            type: 'light',
            id: 'screen1-tile1',
            label: 'Hall',
            layout: { x: 1, y: 4, width: 4, height: 1 },
            dataSource: { connection: 'hub', params: { device: '7' } },
        });
        // The group without the tile it held; that tile on the screen, where it was, in its short form.
        expect(tiles[2]).toEqual({ type: 'group', id: 'screen1-tile3', label: 'Upstairs', layout: { x: 1, y: 2, width: 4, height: 2 } });
        expect(tiles[3]).toEqual({ type: 'light', id: 'screen1-tile3-tile1', layout: { x: 1, y: 2, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '9' } } });
        expect(written.connections).toEqual(JSON.parse(FILE).connections);
    });

    it('writes the connections as edited, and a renamed connection in the tiles that use it (E5)', () => {
        const dashboard = parsed(FILE);
        const renamed = (tile: (typeof dashboard.screens)[number]['tiles'][number]) =>
            tile.type === 'group' ? tile : { ...tile, dataSources: Object.fromEntries(Object.entries(tile.dataSources).map(([name, source]) => [name, { ...source, connection: 'hubitat' }])) };
        const edited: Dashboard = {
            ...dashboard,
            connections: {
                hubitat: dashboard.connections.hub!,
                p1: { driver: 'homewizardp1', config: { host: '192.168.1.98' } },
            },
            screens: [{ ...dashboard.screens[0]!, tiles: dashboard.screens[0]!.tiles.map(renamed) }],
        };

        const written = JSON.parse(writeDashboard(FILE, edited));

        expect(written.connections).toEqual({
            hubitat: { driver: 'hubitat', config: { url: 'http://hub.test', token: 'tok' } },
            p1: { driver: 'homewizardp1', config: { host: '192.168.1.98' } },
        });
        // The short form stays short; only its connection changed.
        expect(written.screens[0].tiles[0].dataSource).toEqual({ connection: 'hubitat', params: { device: '7' } });
        expect(written.screens[0].tiles[3].dataSource).toEqual({ connection: 'hubitat', params: { device: '9' } });
        expect(written.screens[0].tiles[0].dataSources).toBeUndefined();
    });

    it('keeps the indentation and the final newline', () => {
        const text = writeDashboard(FILE, parsed(FILE));

        expect(text).toMatch(/^\{\n {4}"schemaVersion"/);
        expect(text.endsWith('}\n')).toBe(true);
    });

    it('writes the connections first and each tile\'s keys in one order, however the file had them (S-4a)', () => {
        const scrambled = `${JSON.stringify({
            screens: [
                {
                    name: 'Main',
                    tiles: [
                        {
                            options: { unit: '°C' },
                            tap: { kind: 'screen', screen: 'Main' },
                            label: 'Hall',
                            titleIcon: 'fire',
                            dataSource: { connection: 'hub', params: { device: '7' } },
                            layout: { x: 1, y: 1, width: 2, height: 1 },
                            type: 'value',
                            id: 'hall',
                        },
                    ],
                },
            ],
            grid: { columns: 4 },
            connections: { hub: { driver: 'hubitat', config: { url: 'http://hub.test', token: 'tok' } } },
            schemaVersion: 4,
        })}\n`;
        const written = JSON.parse(writeDashboard(scrambled, parsed(scrambled))) as { screens: { tiles: Record<string, unknown>[] }[] };

        expect(Object.keys(written)).toEqual(['schemaVersion', 'connections', 'screens', 'grid']);
        // The keys not in the order follow, as the file had them.
        expect(Object.keys(written.screens[0]!.tiles[0]!)).toEqual(['id', 'type', 'layout', 'dataSource', 'label', 'options', 'tap', 'titleIcon']);
    });

    it('writes a migrated file in the same order, a group\'s tiles too', () => {
        const migrated = migrateDashboardText(FILE);
        if (!migrated.ok) {
            throw new Error(migrated.issues.join('; '));
        }

        const [hall, , group] = (JSON.parse(migrated.text) as { screens: { tiles: Record<string, unknown>[] }[] }).screens[0]!.tiles;

        expect(Object.keys(hall!)).toEqual(['type', 'layout', 'dataSource', 'label']);
        expect(Object.keys((group!.tiles as Record<string, unknown>[])[0]!)).toEqual(['type', 'layout', 'dataSource']);
    });

    it('gives the same dashboard when nothing changed, ids aside', () => {
        const once = writeDashboard(FILE, parsed(FILE));

        expect(parsed(once)).toEqual(parsed(FILE));
        expect(writeDashboard(once, parsed(once))).toBe(once);
    });

    it('writes copies as the file has the original, and new tiles in the form they were made in', () => {
        const dashboard = parsed(FILE);
        const [hall, , group] = dashboard.screens[0]!.tiles;
        const own = dashboard.screens[0]!.tiles.length;
        const copy = { ...hall!, id: 'hall-copy', layout: { x: 3, y: 4, width: 2, height: 1 } };
        const groupCopy = { ...group!, id: 'group-copy', layout: { ...group!.layout, y: 5 } };
        const added = parsed(`{"schemaVersion":1,"screens":[{"name":"x","tiles":[{"type":"value","id":"new-value","label":"New","layout":{"x":1,"y":7,"width":2,"height":2}}]}]}`).screens[0]!.tiles[0]!;
        const edited: Dashboard = { ...dashboard, screens: [{ ...dashboard.screens[0]!, tiles: [...dashboard.screens[0]!.tiles, copy, groupCopy, added] }] };
        const origins = new Map([
            ['hall-copy', { copyOf: 'screen1-tile1' }],
            ['group-copy', { copyOf: 'screen1-tile3' }],
            ['new-value', { json: { type: 'value', label: 'New' } }],
        ]);

        const tiles = JSON.parse(writeDashboard(FILE, edited, origins)).screens[0].tiles;

        expect(tiles[own]).toEqual({ type: 'light', id: 'hall-copy', label: 'Hall', layout: { x: 3, y: 4, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '7' } } });
        expect(tiles[own + 1]).toEqual({ type: 'group', id: 'group-copy', label: 'Upstairs', layout: { x: 1, y: 5, width: 4, height: 2 } });
        expect(tiles[own + 2]).toEqual({ type: 'value', id: 'new-value', label: 'New', layout: { x: 1, y: 7, width: 2, height: 2 } });
    });

    it("writes a tile's edited title, title icon and data source, the one source in its short form (E6)", () => {
        const dashboard = parsed(FILE);
        const [hall, fan] = dashboard.screens[0]!.tiles;
        if (hall!.type === 'group' || fan!.type === 'group') {
            throw new Error('not tiles');
        }
        const edited: Dashboard = {
            ...dashboard,
            screens: [{
                ...dashboard.screens[0]!,
                tiles: [
                    { ...hall!, label: 'Hallway', titleIcon: 'house', dataSources: { primary: { connection: 'hub', params: { device: '12', attribute: 'switch' } } } },
                    fan!,
                    ...dashboard.screens[0]!.tiles.slice(2),
                ],
            }],
        };

        const tiles = JSON.parse(writeDashboard(FILE, edited)).screens[0].tiles;

        expect(tiles[0]).toEqual({
            type: 'light',
            id: 'screen1-tile1',
            label: 'Hallway',
            layout: { x: 1, y: 1, width: 2, height: 1 },
            dataSource: { connection: 'hub', params: { device: '12', attribute: 'switch' } },
            titleIcon: 'house',
        });
        // Untouched: as the file has it.
        expect(tiles[1]).toEqual({ type: 'switch', id: 'fan', layout: { x: 3, y: 1, width: 2, height: 1 }, dataSource: { connection: 'hub', params: { device: '8' } } });
    });

    it('refuses a result that does not validate', () => {
        const dashboard = parsed(FILE);
        const hall = dashboard.screens[0]!.tiles[0]!;
        const outside = { ...hall, layout: { ...hall.layout, x: 0 } };
        const edited: Dashboard = { ...dashboard, screens: [{ ...dashboard.screens[0]!, tiles: [outside] }] };

        expect(() => writeDashboard(FILE, edited)).toThrow(/not valid/);
    });
});

describe('the sources a tile\'s options name (§5.7)', () => {
    it('finds them through slots at any depth: lists, sub-objects, a table cell that reads', () => {
        expect([...sourcesNamed('value', { source: 'primary', gauge: { max: 1, secondary: { source: 'total' } }, sparkline: { source: 'history' } })]).toEqual(['primary', 'total', 'history']);
        // A sparkline without a source of its own reads the value's (tiles spec SP-4).
        expect([...sourcesNamed('value', { source: 'primary', sparkline: {} })]).toEqual(['primary']);
        expect([...sourcesNamed('graph', { graph: { series: [{ source: 'a' }, { source: 'b' }] } })]).toEqual(['a', 'b']);
        expect([...sourcesNamed('table', { columns: [{ label: 'a' }, { label: 'b' }], rows: [['text', { source: 'cell' }]] })]).toEqual(['cell']);
        expect([...sourcesNamed('solar', { pv: 'pv', grid: 'grid' })]).toEqual(['pv', 'grid']);
    });
});

describe('options written without their defaults (§5.7)', () => {
    it('leaves out what equals a default, at any depth, and an object left at its default', () => {
        const action = ActionOptionsSchema.parse({ command: 'refresh' });
        const thermostat = ThermostatOptionsSchema.parse({ temperature: { source: 't' }, setpoint: { source: 's', unit: '°C' } });

        expect(withoutDefaults(tileOptionsJsonSchema('action'), action)).toEqual({ command: 'refresh' });
        expect(withoutDefaults(tileOptionsJsonSchema('thermostat'), thermostat)).toEqual({ temperature: { source: 't' }, setpoint: { source: 's', unit: '°C' } });
        expect(withoutDefaults(tileOptionsJsonSchema('thermostat'), { ...thermostat, gauge: { min: 15, max: 30, colors: 'blue-yellow-red' } })).toMatchObject({ gauge: { min: 15 } });
        // A thermostat read whole: the way whose fields it has (device-roles.md TH-1).
        expect(withoutDefaults(tileOptionsJsonSchema('thermostat'), ThermostatOptionsSchema.parse({ source: 'living', numberFormat: '0.#' }))).toEqual({ source: 'living', numberFormat: '0.#' });
    });

    it('keeps what a list holds, each item without its defaults', () => {
        const graph = GraphOptionsSchema.parse({ graph: { series: [{ source: 'a' }, { source: 'b', color: '#ff0000' }] } });

        expect(withoutDefaults(tileOptionsJsonSchema('graph'), graph)).toEqual({ graph: { series: [{ source: 'a' }, { source: 'b', color: '#ff0000' }] } });
    });
});

describe('style rules in the file (dashboard-editor SR-6)', () => {
    it('writes none where there are none, and the rules as they are where there are', () => {
        const tileOf = (options: Record<string, unknown>) => parsed(JSON.stringify({ schemaVersion: 4, screens: [{ name: 'Main', tiles: [{ type: 'value', id: 'v', layout: { x: 1, y: 1, width: 2, height: 2 }, options }] }] })).screens[0]!.tiles[0]!;
        expect(tileFileForm(tileOf({}))).not.toHaveProperty('options.styleRules');

        const rules = [{ when: 'value > 5', style: { background: '#ffff00' } }];
        expect(tileFileForm(tileOf({ styleRules: rules }))).toMatchObject({ options: { styleRules: rules } });
    });
});

describe('the style (TS-1, TS-2)', () => {
    it("writes a tile's style and the dashboard's when they change, and nothing when they do not", () => {
        const dashboard = parsed(FILE);
        const [hall, ...others] = dashboard.screens[0]!.tiles;
        const edited: Dashboard = {
            ...dashboard,
            tileStyles: [{ style: { background: '#202020', title: '#ffcc00', text: '#ffffe0' }, options: {} }],
            screens: [{ ...dashboard.screens[0]!, tiles: [{ ...hall!, style: { border: '#ff0000', background: undefined, padding: 8 } }, ...others] }],
        };

        const written = JSON.parse(writeDashboard(FILE, edited));

        expect(written.tileStyles).toEqual([{ style: { background: '#202020', title: '#ffcc00', text: '#ffffe0' } }]);
        expect(written.screens[0].tiles[0].style).toEqual({ border: '#ff0000', padding: 8 });
        expect(writeDashboard(FILE, dashboard)).not.toMatch(/"style"|tileStyles/);
        expect(parsed(writeDashboard(FILE, edited)).tileStyles).toEqual([{ style: { background: '#202020', title: '#ffcc00', text: '#ffffe0' }, options: {} }]);
    });

    it('removes the styles when none is left', () => {
        const withStyle = writeDashboard(FILE, { ...parsed(FILE), tileStyles: [{ style: { text: '#ffffff' }, options: {} }] });

        expect(JSON.parse(writeDashboard(withStyle, { ...parsed(withStyle), tileStyles: [] }))).not.toHaveProperty('tileStyles');
    });
});

describe('the grid and the background (dashboard-editor §5.11, issue #35)', () => {
    it('writes a grid made larger, its margin and spacing, and the background, only when they change', () => {
        const dashboard = parsed(FILE);
        const edited: Dashboard = { ...dashboard, grid: { columns: 64, rows: 64, margin: 2, spacing: 8 }, background: '#202020' };

        const written = JSON.parse(writeDashboard(FILE, edited));

        expect(written.grid).toEqual({ columns: 64, rows: 64, margin: 2, spacing: 8 });
        expect(written.background).toBe('#202020');
        expect(parsed(writeDashboard(FILE, edited))).toMatchObject({ grid: { columns: 64, rows: 64, margin: 2, spacing: 8 }, background: '#202020' });
        expect(writeDashboard(FILE, dashboard)).not.toMatch(/"background"|"margin"/);
        expect(JSON.parse(writeDashboard(writeDashboard(FILE, edited), { ...edited, background: undefined }))).not.toHaveProperty('background');
    });

    it('reads a grid without margin and spacing as before, and refuses a negative one', () => {
        expect(parsed(FILE).grid).not.toHaveProperty('margin');
        const negative = JSON.stringify({ ...JSON.parse(FILE), grid: { columns: 4, spacing: -1 } });
        expect(parseDashboard(negative).ok).toBe(false);
    });
});

describe('a tile in its file form (L-14)', () => {
    const parsed = (tile: Record<string, unknown>) => {
        const result = parseDashboard(JSON.stringify({ schemaVersion: 2, connections: { hub: { driver: 'hubitat', config: {} } }, screens: [{ name: 'Main', tiles: [tile] }] }));
        if (!result.ok) {
            throw new Error(result.issues.join('; '));
        }

        return result.dashboard.screens[0]!.tiles[0]!;
    };

    it('writes one source short and options without their defaults', () => {
        const tile = parsed({ type: 'value', id: 'p1', label: 'P1', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: 'hub', params: { device: '1' } }, options: { unit: 'W', numberFormat: '0' } });

        expect(tileFileForm(tile)).toEqual({ type: 'value', id: 'p1', label: 'P1', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: 'hub', params: { device: '1' } }, options: { unit: 'W' } });
    });

    it('writes several sources by name, and a group as a box with its colors', () => {
        const thermostat = parsed({
            type: 'thermostat',
            layout: { x: 1, y: 1, width: 2, height: 2 },
            dataSources: { t: { connection: 'hub', params: { a: 'temperature' } }, s: { connection: 'hub', params: { a: 'setpoint' } } },
            options: { temperature: { source: 't' }, setpoint: { source: 's' } },
        });
        expect(tileFileForm(thermostat)).toMatchObject({ dataSources: { t: { connection: 'hub' }, s: { connection: 'hub' } }, options: { temperature: { source: 't' }, setpoint: { source: 's' } } });
        expect(tileFileForm(thermostat)).not.toHaveProperty('dataSource');

        const group = parsed({ type: 'group', id: 'g', label: 'Lights', layout: { x: 1, y: 1, width: 4, height: 4 }, style: { border: '#ffffff' } });
        expect(tileFileForm(group)).toEqual({ type: 'group', id: 'g', label: 'Lights', layout: { x: 1, y: 1, width: 4, height: 4 }, style: { border: '#ffffff' } });
    });
});
describe('a tile\'s tap in the file (tiles spec TA-7, TA-8)', () => {
    it('writes a tap that is set, changed or taken away, and nothing where there is none', () => {
        const dashboard = parsed(FILE);
        const [hall, fan, ...others] = dashboard.screens[0]!.tiles;
        const withTap = (tap: unknown) : Dashboard => ({ ...dashboard, screens: [{ ...dashboard.screens[0]!, tiles: [hall!, { ...fan!, tap } as typeof fan & {}, ...others] }] });

        const set = writeDashboard(FILE, withTap({ kind: 'screen', screen: 'Main' }));
        expect(JSON.parse(set).screens[0].tiles[1].tap).toEqual({ kind: 'screen', screen: 'Main' });
        expect(writeDashboard(FILE, dashboard)).not.toMatch(/"tap"/);

        const changed = writeDashboard(set, { ...parsed(set), screens: withTap({ kind: 'screen', screen: 'Other' }).screens });
        expect(JSON.parse(changed).screens[0].tiles[1].tap).toEqual({ kind: 'screen', screen: 'Other' });

        expect(writeDashboard(set, { ...parsed(set), screens: withTap(undefined).screens })).not.toMatch(/"tap"/);
    });

    it('writes it in a tile\'s file form, with the source of its command', () => {
        const result = parseDashboard(JSON.stringify({
            schemaVersion: 4,
            connections: { hub: { driver: 'hubitat', config: {} } },
            screens: [{
                name: 'Main',
                tiles: [{
                    type: 'value',
                    id: 'p1',
                    layout: { x: 1, y: 1, width: 2, height: 2 },
                    dataSources: { primary: { connection: 'hub', params: { device: '1' } }, tap: { connection: 'hub', params: { device: '2' } } },
                    tap: { kind: 'command', source: 'tap', command: 'push', argument: 1 },
                }],
            }],
        }));
        if (!result.ok) {
            throw new Error(result.issues.join('; '));
        }

        expect(tileFileForm(result.dashboard.screens[0]!.tiles[0]!)).toMatchObject({
            dataSources: { tap: { connection: 'hub', params: { device: '2' } } },
            tap: { kind: 'command', source: 'tap', command: 'push', argument: 1 },
        });
    });
});

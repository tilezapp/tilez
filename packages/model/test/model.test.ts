import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NONE, SCHEMA_VERSION, TileSchema, TileStyleSchema, hasOwnTap, tapOf, tileSlots, tilesOf, type Dashboard } from '../src/dashboard.ts';
import { dashboardJsonSchema, joinSecrets, parseDashboard, redactDashboard, splitSecrets, withoutPlaceholders } from '../src/parse.ts';
import { isSecret, placeholderName, secret, secretKeys, secretPlaceholder } from '../src/secret.ts';

/** A small dashboard in the new format, with made-up hosts and credentials. */
function sample() : Record<string, unknown> {
    return {
        schemaVersion: 1,
        connections: {
            anna: { driver: 'anna', config: { host: '10.0.0.3', username: 'smile', password: 'pw' } },
            influx: { driver: 'influx', config: { url: 'http://influx.test', token: 'tok' } },
        },
        screens: [
            {
                name: 'Main',
                tiles: [
                    {
                        type: 'value',
                        label: 'WARM WATER',
                        layout: { x: 24, y: 41, width: 5, height: 8 },
                        dataSources: { primary: { connection: 'anna', params: { tag: 'device', tagValue: 'water_heater', attribute: 'temperature' } } },
                        options: { source: 'primary', numberFormat: '0.0', units: [{ text: '°' }] },
                    },
                    {
                        type: 'value',
                        label: 'OUTSIDE',
                        layout: { x: 24, y: 33, width: 9, height: 8 },
                        dataSources: {
                            primary: { connection: 'influx', unit: 'F', params: { query: 'select last(tempf) from weather' } },
                            history: { connection: 'influx', unit: 'F', params: { query: 'select mean(tempf) from weather' } },
                        },
                        options: {
                            source: 'primary',
                            numberFormat: '0.0',
                            units: [{ convertTo: 'C', text: '°C' }, { convertTo: 'F', text: '°F' }],
                            graph: { lineWidth: 3, series: [{ source: 'history' }] },
                        },
                    },
                    { type: 'video', label: 'Driveway', layout: { x: 1, y: 1, width: 32, height: 32 }, options: { url: 'rtsp://10.0.0.9:7447/key' } },
                ],
            },
        ],
    };
}

describe('parseDashboard', () => {
    it('accepts a valid dashboard and fills in the defaults', () => {
        const result = parseDashboard(JSON.stringify(sample()));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        const screen = result.dashboard.screens[0]!;
        expect(result.dashboard.grid).toEqual({ columns: 48, rows: 48 });
        const outside = screen.tiles[1]!;
        // Migrated from version 1 through 4: the graph is a sparkline (tiles spec SP-8).
        expect(outside.type === 'value' && outside.options.sparkline).toEqual({ source: 'history', color: '#ffffff', lineWidth: 3, fill: false, placement: 'below' });
        expect(tilesOf(screen)[2]!.dataSources).toEqual({});
    });

    it('refuses a file without a schema version', () => {
        expect(parseDashboard({ screens: [] })).toEqual({ ok: false, issues: ['schemaVersion is missing: this is not a Tilez dashboard'] });
    });

    it('refuses a newer schema version and broken JSON', () => {
        expect(parseDashboard({ ...sample(), schemaVersion: SCHEMA_VERSION + 1 })).toEqual({ ok: false, issues: [expect.stringContaining('newer than this app')] });
        expect(parseDashboard('{"schemaVersion": 1,')).toEqual({ ok: false, issues: [expect.stringContaining('not JSON')] });
    });

    it('reports schema errors with their path', () => {
        const broken = sample();
        const screens = broken.screens as { tiles: { layout: { x: number } }[] }[];
        screens[0]!.tiles[0]!.layout.x = 0;
        const result = parseDashboard(broken);
        expect(result.ok).toBe(false);
        expect(!result.ok && result.issues[0]).toMatch(/^screens\.0\.tiles\.0\.layout\.x: /);
    });

    it('reports names that refer to nothing', () => {
        const broken = sample();
        const tiles = (broken.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        (tiles[0]!.dataSources as Record<string, { connection: string }>).primary!.connection = 'hubitat';
        (tiles[1]!.options as { graph: { series: { source: string }[] } }).graph.series[0]!.source = 'past';
        const result = parseDashboard(broken);
        expect(result).toEqual({
            ok: false,
            issues: [
                'screens[0].tiles[0] (WARM WATER).dataSources.primary: no connection named "hubitat"',
                'screens[0].tiles[1] (OUTSIDE).options.sparkline.source: no data source named "past" in this tile',
            ],
        });
    });
});

describe('tile style', () => {
    it('take "none" as a background, border or title background, and sizes of zero and more (issues #11, #12)', () => {
        expect(TileStyleSchema.parse({ border: NONE, background: NONE, titleBackground: NONE, padding: 0, borderWidth: 1.5 })).toEqual({ border: 'none', background: 'none', titleBackground: 'none', padding: 0, borderWidth: 1.5 });
        expect(TileStyleSchema.parse({ titleUppercase: false })).toEqual({ titleUppercase: false });
        expect(TileStyleSchema.safeParse({ titleUppercase: 'no' }).success).toBe(false);
        expect(TileStyleSchema.safeParse({ title: 'none' }).success).toBe(false);
        expect(TileStyleSchema.safeParse({ text: 'none' }).success).toBe(false);
        expect(TileStyleSchema.safeParse({ border: 'nothing' }).success).toBe(false);
        expect(TileStyleSchema.safeParse({ radius: -1 }).success).toBe(false);
    });
});

describe('style rules (dashboard-editor spec §5.10)', () => {
    const layout = { x: 1, y: 1, width: 2, height: 2 };

    it('take a condition on the value and a style, as the owner wrote them (SR-6)', () => {
        const tile = TileSchema.parse({
            type: 'value',
            layout,
            options: {
                styleRules: [
                    { when: 'value > 5', style: { background: '#ffff00' } },
                    { when: 'value > 10', style: { background: '#ff0000', border: '#ff0000', text: '#ffffff' } },
                ],
            },
        });

        expect(tile.type === 'value' && tile.options.styleRules).toEqual([
            { when: 'value > 5', style: { background: '#ffff00' } },
            { when: 'value > 10', style: { background: '#ff0000', border: '#ff0000', text: '#ffffff' } },
        ]);
        expect(TileSchema.parse({ type: 'value', layout }).type === 'value').toBe(true);
    });

    it('refuse a condition that does not parse or names something else, saying why (SR-4)', () => {
        const issues = (when: string) : string[] => {
            const result = TileSchema.safeParse({ type: 'value', layout, options: { styleRules: [{ when, style: {} }] } });

            return result.success ? [] : result.error.issues.map((issue) => issue.message);
        };

        expect(issues('value >= 5 and value < 10')).toEqual([]);
        expect(issues('value >')).toEqual([expect.stringContaining('unexpected end')]);
        expect(issues('temperature > 5')).toEqual(['use only "value" in it, such as value > 10']);
        expect(issues('')).not.toEqual([]);
    });
});

describe('light tile', () => {
    it('takes its device from a source, with the lightbulb as its default icon', () => {
        const dashboard = sample();
        (dashboard.connections as Record<string, unknown>).hubitat = { driver: 'hubitat', config: { host: '10.0.0.5', appId: 12, token: 'tok' } };
        const tiles = (dashboard.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({
            type: 'light',
            label: 'Kitchen',
            layout: { x: 33, y: 1, width: 6, height: 6 },
            dataSources: { primary: { connection: 'hubitat', params: { device: 42 } } },
            options: { source: 'primary' },
        });
        tiles.push({
            type: 'light',
            layout: { x: 39, y: 1, width: 6, height: 6 },
            dataSources: { other: { connection: 'hubitat', params: { device: 43 } } },
            options: { source: 'lamp', icon: 'lamp_floor' },
        });

        const result = parseDashboard(dashboard);
        expect(result).toEqual({
            ok: false,
            issues: ['screens[0].tiles[4].options.source: no data source named "lamp" in this tile'],
        });

        tiles.pop();
        const parsed = parseDashboard(dashboard);
        expect(parsed.ok && parsed.dashboard.screens[0]!.tiles[3]).toMatchObject({ type: 'light', options: { source: 'primary', icon: 'lightbulb' } });
    });
});

describe('thermostat tile (device-roles.md TH-1)', () => {
    const layout = { x: 1, y: 1, width: 2, height: 2 };
    const optionsOf = (options?: Record<string, unknown>) : unknown => TileSchema.parse({ type: 'thermostat', layout, ...(options ? { options } : {}) }).options;

    it('is a thermostat, one source read whole, unless it names a temperature and a set point, as older files do', () => {
        expect(optionsOf()).toMatchObject({ source: 'primary', numberFormat: '0.0', gauge: { min: 10, max: 30 } });
        expect(optionsOf({ source: 'living' })).toMatchObject({ source: 'living' });
        expect(optionsOf({ temperature: { source: 't' }, setpoint: { source: 's', command: 'setHeatingSetpoint' }, mode: { source: 'm', command: 'setThermostatMode' } })).toEqual(expect.objectContaining({
            temperature: { source: 't', numberFormat: '0.0' },
            setpoint: { source: 's', numberFormat: '0.0', unit: '', command: 'setHeatingSetpoint' },
            mode: { source: 'm', command: 'setThermostatMode', modes: [] },
        }));
        // Half of each is neither.
        expect(TileSchema.safeParse({ type: 'thermostat', layout, options: { source: 'living', temperature: { source: 't' } } }).success).toBe(false);
    });

    it("has the slots of both ways, the thermostat's first, which a new tile opens on", () => {
        expect(tileSlots('thermostat').map((slot) => [slot.path.join('.'), slot.gives])).toEqual([
            ['source', ['thermostat']],
            ['temperature.source', ['number']],
            ['setpoint.source', ['number']],
            ['setpoint.through', []],
            ['cooling.source', ['number']],
            ['cooling.through', []],
            ['mode.source', ['text']],
            ['mode.through', []],
            ['state.source', ['text', 'onOff']],
        ]);
    });
});

describe('short form', () => {
    /** A dashboard with these tiles on its one screen. */
    const withTiles = (...tiles: Record<string, unknown>[]) : Record<string, unknown> => ({
        schemaVersion: 1,
        connections: { hubitat: { driver: 'hubitat', config: { host: '10.0.0.5', appId: 12, token: 'tok' } }, influx: { driver: 'influx', config: { url: 'http://influx.test' } } },
        screens: [{ name: 'Main', tiles }],
    });
    const layout = { x: 1, y: 1, width: 5, height: 5 };

    it('finds the source names of every tile type through the slots in its schema', () => {
        const influx = { connection: 'influx', params: {} };
        const result = parseDashboard(withTiles(
            { type: 'value', layout, dataSources: { primary: influx }, options: { gauge: { max: 10, secondary: { source: 'total' } } } },
            { type: 'solar', layout, dataSources: { pv: influx }, options: { pv: 'pv', grid: 'mains' } },
            { type: 'thermostat', layout, dataSources: { t: influx }, options: { temperature: { source: 't' }, setpoint: { source: 'goal' } } },
            { type: 'table', layout, dataSources: { a: influx }, options: { columns: [{ label: 'A' }, { label: 'B' }], rows: [['x', { source: 'a' }], [{ source: 'b' }, 'y']] } },
            { type: 'video', layout, options: { url: 'rtsp://10.0.0.9/key' } },
        ));

        expect(result).toEqual({
            ok: false,
            issues: [
                'screens[0].tiles[0].options.gauge.secondary.source: no data source named "total" in this tile',
                'screens[0].tiles[1].options.grid: no data source named "mains" in this tile',
                'screens[0].tiles[2].options.setpoint.source: no data source named "goal" in this tile',
                'screens[0].tiles[3].options.rows[1][0].source: no data source named "b" in this tile',
            ],
        });
    });

    it('takes one data source as dataSource, and options.source as primary', () => {
        const result = parseDashboard(withTiles({ type: 'light', label: 'Office', layout, dataSource: { connection: 'hubitat', params: { device: 7 } } }));

        expect(result.ok && result.dashboard.screens[0]!.tiles[0]).toEqual({
            id: 'screen1-tile1',
            type: 'light',
            label: 'Office',
            layout,
            dataSources: { primary: { connection: 'hubitat', params: { device: 7 } } },
            options: { source: 'primary', icon: 'lightbulb' },
        });
    });

    it('combines dataSource with further named sources', () => {
        const result = parseDashboard(withTiles({
            type: 'value',
            layout,
            dataSource: { connection: 'influx', unit: 'W', params: { query: 'select 1' } },
            dataSources: { total: { connection: 'influx', params: { query: 'select 2' } } },
            options: { gauge: { max: 1000, secondary: { source: 'total' } } },
        }));

        expect(result.ok && result.dashboard.screens[0]!.tiles[0]).toMatchObject({
            dataSources: { primary: { connection: 'influx' }, total: { connection: 'influx' } },
            options: { source: 'primary', numberFormat: '0', gauge: { secondary: { source: 'total' } } },
        });
    });

    it('refuses dataSource together with dataSources.primary, and a default primary that does not exist', () => {
        const both = parseDashboard(withTiles({
            type: 'light',
            layout,
            dataSource: { connection: 'hubitat', params: { device: 7 } },
            dataSources: { primary: { connection: 'hubitat', params: { device: 8 } } },
        }));
        expect(both).toEqual({ ok: false, issues: ['screens.0.tiles.0.dataSource: dataSource is short for dataSources.primary; give one of them, not both'] });

        const named = parseDashboard(withTiles({ type: 'light', layout, dataSources: { lamp: { connection: 'hubitat', params: { device: 7 } } } }));
        expect(named).toEqual({ ok: false, issues: ['screens[0].tiles[0].options.source: no data source named "primary" in this tile'] });
    });

    it('takes a tile with no data sources at all as not set up yet', () => {
        const result = parseDashboard(withTiles({ type: 'value', layout }, { type: 'thermostat', layout, options: { temperature: { source: 't' }, setpoint: { source: 's' } } }));

        expect(result.ok).toBe(true);
    });

    it('takes a tile whose only data source is its tap\'s as one without, and still checks one that has more', () => {
        const tap = { kind: 'command', source: 'tap', command: 'on' };
        const lamp = { connection: 'influx', params: { device: 7 } };

        const tapOnly = parseDashboard(withTiles(
            { type: 'text', layout, options: { text: 'Good night' }, dataSources: { tap: lamp }, tap },
            { type: 'value', layout, dataSources: { tap: lamp }, tap },
        ));
        expect(tapOnly).toMatchObject({ ok: true, dashboard: { screens: [{ tiles: [{ options: { text: 'Good night' }, dataSources: { tap: { connection: 'influx' } }, tap }, { type: 'value' }] }] } });

        const other = parseDashboard(withTiles({ type: 'text', layout, dataSources: { tap: lamp, reading: lamp }, tap }));
        expect(other).toEqual({ ok: false, issues: ['screens[0].tiles[0].options.source: no data source named "primary" in this tile'] });

        // The options name the tap's source too: the tile reads it, and what else it names must be there.
        const shared = parseDashboard(withTiles({ type: 'value', layout, options: { source: 'tap', sparkline: { source: 'past' } }, dataSources: { tap: lamp }, tap }));
        expect(shared).toEqual({ ok: false, issues: ['screens[0].tiles[0].options.sparkline.source: no data source named "past" in this tile'] });
    });

    it('keeps the long form valid', () => {
        expect(parseDashboard(sample()).ok).toBe(true);
    });
});

describe('tile ids', () => {
    it('keeps the ids a file gives, and derives the others from their place, never taking a given one', () => {
        const dashboard = sample();
        const tiles = (dashboard.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles[1]!.id = 'outside';
        tiles[2]!.id = 'screen1-tile1';
        const result = parseDashboard(dashboard);

        expect(result.ok && result.dashboard.screens[0]!.tiles.map((tile) => tile.id)).toEqual(['screen1-tile1-2', 'outside', 'screen1-tile1']);
    });

    it('refuses two tiles with the same id', () => {
        const dashboard = sample();
        const tiles = (dashboard.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles[0]!.id = 'twice';
        tiles[2]!.id = 'twice';

        expect(parseDashboard(dashboard)).toEqual({ ok: false, issues: ['screens.0.tiles.2.id: another tile has the id "twice"'] });
    });
});

describe('credentials (decision §12)', () => {
    it('marks fields, also inside optional', () => {
        const schema = z.object({ host: z.string(), password: secret(z.string()).optional(), token: secret(z.string()) });
        expect(secretKeys(schema)).toEqual(['password', 'token']);
        expect(isSecret(z.string())).toBe(false);
    });

    it('redacts marked config fields in a copy, not a camera\'s address', () => {
        const result = parseDashboard(sample());
        if (!result.ok) {
            throw new Error(result.issues.join('; '));
        }

        const redacted = redactDashboard(result.dashboard, (driver) => (driver === 'anna' ? ['password'] : driver === 'influx' ? ['token'] : []));
        expect(redacted.connections.anna!.config).toEqual({ host: '10.0.0.3', username: 'smile', password: '***' });
        expect(redacted.connections.influx!.config.token).toBe('***');
        const video = redacted.screens[0]!.tiles[2]!;
        expect(video.type === 'video' && 'url' in video.options && video.options.url).toMatch(/^rtsp:/);
        expect(result.dashboard.connections.anna!.config.password).toBe('pw');
    });
});

describe('credentials as placeholders (secrets SE-1 to SE-3)', () => {
    const secretKeysOf = (driver: string) : string[] => (driver === 'anna' ? ['password'] : driver === 'influx' ? ['token'] : []);

    function parsed() : Dashboard {
        const result = parseDashboard(sample());
        if (!result.ok) {
            throw new Error(result.issues.join('; '));
        }

        return result.dashboard;
    }

    it('reads a placeholder, and nothing else, as one', () => {
        expect(placeholderName(secretPlaceholder('anna.password'))).toBe('anna.password');
        expect(placeholderName('${secret:hall lights.appKey}')).toBe('hall lights.appKey');
        expect(placeholderName('pw')).toBeUndefined();
        expect(placeholderName('${secret:}')).toBeUndefined();
        expect(placeholderName('x${secret:a}')).toBeUndefined();
        expect(placeholderName(42)).toBeUndefined();
    });

    it('splits the marked fields into placeholders and values, and joins them back', () => {
        const dashboard = parsed();
        const split = splitSecrets(dashboard, secretKeysOf);

        expect(split.values).toEqual({ 'anna.password': 'pw', 'influx.token': 'tok' });
        expect(split.dashboard.connections.anna!.config).toEqual({ host: '10.0.0.3', username: 'smile', password: '${secret:anna.password}' });
        expect(split.dashboard.connections.influx!.config.token).toBe('${secret:influx.token}');
        expect(dashboard.connections.anna!.config.password).toBe('pw');
        expect(joinSecrets(split.dashboard, split.values)).toEqual(dashboard);
    });

    it('leaves placeholders and empty fields as they are when splitting again', () => {
        const once = splitSecrets(parsed(), secretKeysOf);
        const again = splitSecrets(once.dashboard, secretKeysOf);

        expect(again.dashboard).toEqual(once.dashboard);
        expect(again.values).toEqual({});
    });

    it('keeps a placeholder without a value, and values written by hand beside placeholders', () => {
        const dashboard = parsed();
        dashboard.connections.anna!.config.password = secretPlaceholder('anna.password');

        const joined = joinSecrets(dashboard, {});

        expect(joined.connections.anna!.config.password).toBe('${secret:anna.password}');
        expect(joined.connections.influx!.config.token).toBe('tok');
    });

    it('gives a driver no placeholder, as if the field were missing (SE-2)', () => {
        expect(withoutPlaceholders({ host: '10.0.0.3', password: '${secret:anna.password}' })).toEqual({ host: '10.0.0.3' });
        expect(withoutPlaceholders({ host: '10.0.0.3', password: 'pw' })).toEqual({ host: '10.0.0.3', password: 'pw' });
    });
});

describe('dashboardJsonSchema', () => {
    it('exports a JSON Schema in which defaulted fields are optional', () => {
        const schema = dashboardJsonSchema();
        expect(schema.type).toBe('object');
        expect(schema.required).toEqual(['schemaVersion', 'screens']);
    });
});

describe('the dashboard\'s grid', () => {
    const grid = (value: unknown) => {
        const result = parseDashboard({ ...sample(), grid: value });

        return result.ok ? result.dashboard.grid : result.issues;
    };

    it('fills the screen with rows, and scrolls without them', () => {
        expect(grid({ columns: 24, rows: 12 })).toEqual({ columns: 24, rows: 12 });
        expect(grid({ rows: 30 })).toEqual({ columns: 48, rows: 30 });
        expect(grid({ columns: 6 })).toEqual({ columns: 6 });
        expect(grid({})).toEqual({ columns: 4 });
    });

    it('is refused on a screen, where it used to be', () => {
        const old = sample();
        ((old.screens as Record<string, unknown>[])[0]!).grid = { columns: 48, rows: 48 };
        const result = parseDashboard(old);

        expect(result.ok).toBe(false);
        expect(!result.ok && result.issues.join()).toContain('for the whole dashboard');
    });
});

describe('a value tile\'s transform', () => {
    const withTransform = (transform: string) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        const value = tiles.find((tile) => tile.type === 'value')!;
        value.options = { ...(value.options as object), transform };

        return parseDashboard(file);
    };

    it('takes arithmetic on value, and refuses other names and bad syntax', () => {
        expect(withTransform('round(value / 1000 * 10) / 10').ok).toBe(true);
        expect(withTransform('price * 2')).toMatchObject({ ok: false, issues: [expect.stringContaining('use only "value" in it')] });
        expect(withTransform('value *')).toMatchObject({ ok: false });
    });
});

describe('switch and action tiles', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ label: 'NEW', layout: { x: 1, y: 40, width: 2, height: 2 }, dataSource: { connection: 'anna', params: {} }, ...extra });

        return parseDashboard(file);
    };

    it('take the short form, with the switch\'s defaults', () => {
        const result = tile({ type: 'switch' });
        expect(result.ok && result.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'switch', options: { source: 'primary', onIcon: 'toggle-large-on', offColor: '#808080' } });
        expect(tile({ type: 'action', options: { command: 'push', argument: 2 } }).ok).toBe(true);
    });

    it('take an action without a command: it goes to a screen, or does nothing (tiles spec TA-9)', () => {
        expect(tile({ type: 'action' }).ok).toBe(true);
    });
});

describe('status tile (status-tile.md, issue #17)', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'status', label: 'MODE', layout: { x: 1, y: 40, width: 6, height: 6 }, dataSource: { connection: 'anna', params: {} }, ...extra });

        return parseDashboard(file);
    };

    it('takes the short form, with no command and no states, as a status that shows its value', () => {
        const result = tile({});
        expect(result.ok && result.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'status', options: { source: 'primary', states: [], show: 'both' } });
    });

    it('takes states by value, by condition or for every other value, with a command, a send and a tile style', () => {
        const result = tile({
            options: {
                command: 'mode',
                states: [
                    { value: 'pv', text: 'Solar', icon: 'sun', color: '#32cd32', style: { background: '#203020' } },
                    { value: 3, send: 3 },
                    { value: true },
                    { when: 'value > 5', text: 'Running' },
                    { text: 'Other' },
                ],
            },
        });
        expect(result.ok).toBe(true);
    });

    it('refuses a condition that does not parse and an empty command', () => {
        expect(tile({ options: { states: [{ when: 'value >' }] } }).ok).toBe(false);
        expect(tile({ options: { command: '' } }).ok).toBe(false);
    });
});

describe('image tile (image-tile.md)', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'image', label: 'GARDEN', layout: { x: 1, y: 40, width: 24, height: 16 }, dataSource: { connection: 'anna', params: {} }, ...extra });

        return parseDashboard(file);
    };

    it('takes the short form: the primary source, filling the tile (IM-4, IM-5)', () => {
        const result = tile({});
        expect(result.ok && result.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'image', options: { source: 'primary', fit: 'cover' } });
    });

    it('takes the whole picture, and refuses another fit', () => {
        expect(tile({ options: { fit: 'contain' } }).ok).toBe(true);
        expect(tile({ options: { fit: 'stretch' } }).ok).toBe(false);
    });
});

describe('clock tile (clock-tile.md)', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'clock', layout: { x: 1, y: 40, width: 8, height: 6 }, ...extra });

        return parseDashboard(file);
    };

    it('takes the short form: the time, digital, in the device\'s format and time zone (CL-1 to CL-3)', () => {
        const result = tile({});
        expect(result.ok && result.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'clock', dataSources: {}, options: { face: 'digital', showTime: true, showDate: false, secondsHand: false } });
        expect(result.ok && (result.dashboard.screens[0]!.tiles.at(-1) as { options: Record<string, unknown> }).options).not.toHaveProperty('timeZone');
    });

    it('takes Unicode date patterns and known time zones, and refuses others (CL-4, CL-6)', () => {
        expect(tile({ options: { face: 'analog', showDate: true, dateFormat: "EEEE d MMMM 'at'", timeFormat: 'h:mm a', timeZone: 'Asia/Tokyo' } }).ok).toBe(true);
        expect(tile({ options: { dateFormat: 'dddd' } }).ok).toBe(false);
        expect(tile({ options: { timeFormat: 'HH:mm tt' } }).ok).toBe(false);
        expect(tile({ options: { timeZone: 'Europe/Atlantis' } }).ok).toBe(false);
        expect(tile({ options: { face: 'sundial' } }).ok).toBe(false);
    });
});

describe('graph tile, Chart.js options (graph-tile.md GR-13, GR-14)', () => {
    const tile = (graph: Record<string, unknown>, series: Record<string, unknown> = {}) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'graph', layout: { x: 1, y: 40, width: 12, height: 10 }, dataSource: { connection: 'anna', params: {} }, options: { graph: { series: [{ source: 'primary', ...series }], ...graph } } });

        return parseDashboard(file);
    };

    it('takes any object, for the graph and for a series, and keeps it as it is', () => {
        const chartOptions = { scales: { y: { type: 'logarithmic', grace: '10%' } }, plugins: { title: { display: true, text: 'Power' } } };
        const result = tile({ chartOptions }, { chartOptions: { borderDash: [4, 2], stepped: true } });
        const graph = result.ok ? (result.dashboard.screens[0]!.tiles.at(-1) as { options: { graph: Record<string, unknown> & { series: Record<string, unknown>[] } } }).options.graph : undefined;

        expect(graph?.chartOptions).toEqual(chartOptions);
        expect(graph?.series[0]?.chartOptions).toEqual({ borderDash: [4, 2], stepped: true });
        expect(tile({}).ok).toBe(true);
    });

    it('refuses what is not an object, such as JSON text the editor could not read, saying so', () => {
        const refused = tile({ chartOptions: '{ "scales": ' });
        expect(refused.ok).toBe(false);
        expect(!refused.ok && refused.issues.join('\n')).toMatch(/not valid JSON: an object/);
        expect(tile({ chartOptions: [1, 2] }).ok).toBe(false);
        expect(tile({}, { chartOptions: 'stepped' }).ok).toBe(false);
    });
});

describe('forecast tile (weather.md §4, issue #19)', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'forecast', label: 'WEATHER', layout: { x: 1, y: 40, width: 24, height: 16 }, dataSource: { connection: 'anna', params: {} }, ...extra });

        return parseDashboard(file);
    };

    it('takes the short form: the next days and nights, the slots by the horizon’s default', () => {
        const result = tile({});
        expect(result.ok && result.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'forecast', options: { source: 'primary', horizon: 'medium', showRain: true, showWind: true } });
        expect(result.ok && (result.dashboard.screens[0]!.tiles.at(-1) as { options: { slots?: number } }).options.slots).toBeUndefined();
    });

    it('takes a tile from when there were weather warnings, and leaves its setting out', () => {
        const result = tile({ options: { showWarnings: false } });
        expect(result.ok).toBe(true);
        expect(JSON.stringify(result)).not.toContain('showWarnings');
    });

    it('takes one horizon and a number of slots, and refuses others', () => {
        expect(tile({ options: { horizon: 'short', slots: 12 } }).ok).toBe(true);
        expect(tile({ options: { horizon: 'all' } }).ok).toBe(false);
        expect(tile({ options: { slots: 0 } }).ok).toBe(false);
        expect(tile({ options: { slots: 25 } }).ok).toBe(false);
    });
});

describe('groups', () => {
    const withGroup = (group: Record<string, unknown>) => {
        const file = sample();
        (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles.push({ type: 'group', label: 'LIGHTS', layout: { x: 37, y: 26, width: 10, height: 6 }, ...group });

        return parseDashboard(file);
    };
    const light = (x: number, extra: Record<string, unknown> = {}) => ({ type: 'light', layout: { x, y: 2, width: 5, height: 5 }, dataSource: { connection: 'anna', params: {} }, ...extra });

    it('is a box with a title, holding no tiles', () => {
        const result = withGroup({});
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        const screen = result.dashboard.screens[0]!;
        expect(screen.tiles.at(-1)).toEqual({ type: 'group', id: 'screen1-tile4', label: 'LIGHTS', layout: { x: 37, y: 26, width: 10, height: 6 } });
        expect(tilesOf(screen).map((tile) => tile.type)).not.toContain('group');
    });

    it('reads the tiles a group held (Phase 2 T7) onto the screen, where they were, after the group', () => {
        const result = withGroup({ tiles: [light(1), light(6, { id: 'bath' })] });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }

        const tiles = result.dashboard.screens[0]!.tiles.slice(-3);
        expect(tiles.map((tile) => `${tile.type}:${tile.id}@${tile.layout.x},${tile.layout.y}`)).toEqual(['group:screen1-tile4@37,26', 'light:screen1-tile4-tile1@37,27', 'light:bath@42,27']);
        expect(tiles[0]).not.toHaveProperty('tiles');
    });

    it('still checks the tiles a group held', () => {
        expect(withGroup({ tiles: [{ type: 'group', layout: { x: 1, y: 1, width: 2, height: 2 } }] }).ok).toBe(false);
        expect(withGroup({ tiles: [light(1, { dataSource: undefined, dataSources: { other: { connection: 'anna', params: {} } }, options: { source: 'missing' } })] })).toMatchObject({
            ok: false,
            issues: [expect.stringContaining('options.source: no data source named "missing"')],
        });
    });
});

describe('a tile\'s tap (tiles spec §6, issue #31)', () => {
    const tile = (extra: Record<string, unknown>) => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'value', label: 'NEW', layout: { x: 1, y: 40, width: 4, height: 4 }, dataSource: { connection: 'anna', params: {} }, ...extra });

        return parseDashboard(file);
    };

    it('goes to a screen, or sends a command to a data source of the tile (TA-2)', () => {
        const toScreen = tile({ tap: { kind: 'screen', screen: 'Solar' } });
        expect(toScreen.ok && toScreen.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ tap: { kind: 'screen', screen: 'Solar' } });

        const command = tile({
            dataSources: { tap: { connection: 'anna', params: { device: 'boiler' } } },
            tap: { kind: 'command', source: 'tap', command: 'push', argument: 2 },
        });
        expect(command.ok && command.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ tap: { kind: 'command', source: 'tap', command: 'push', argument: 2 } });
    });

    it('refuses a command to a data source the tile does not have, an unknown kind and an empty screen', () => {
        expect(tile({ tap: { kind: 'command', source: 'tap', command: 'push' } })).toEqual({
            ok: false,
            issues: [expect.stringContaining('tap.source: no data source named "tap"')],
        });
        expect(tile({ tap: { kind: 'url', url: 'https://example.test' } }).ok).toBe(false);
        expect(tile({ tap: { kind: 'screen', screen: '' } }).ok).toBe(false);
    });

    it('is ignored on tiles with a tap of their own, and on a status tile only when it has a command (TA-3)', () => {
        const tap = { kind: 'screen', screen: 'Solar' } as const;
        for (const type of ['value', 'text', 'table', 'solar', 'forecast']) {
            expect(tapOf({ type, tap }), type).toEqual(tap);
        }
        for (const type of ['light', 'switch', 'action', 'thermostat', 'video', 'image', 'graph', 'group']) {
            expect(tapOf({ type, tap }), type).toBeUndefined();
        }
        expect(hasOwnTap({ type: 'status', options: { states: [] } })).toBe(false);
        expect(hasOwnTap({ type: 'status', options: { command: 'set_mode', states: [] } })).toBe(true);
    });

    it('lets an action tile go to a screen, with no command and no device (TA-9)', () => {
        const file = sample();
        const tiles = (file.screens as { tiles: Record<string, unknown>[] }[])[0]!.tiles;
        tiles.push({ type: 'action', layout: { x: 1, y: 40, width: 4, height: 4 }, options: { icon: 'solar-panel' }, tap: { kind: 'screen', screen: 'Solar' } });
        tiles.push({ type: 'action', layout: { x: 5, y: 40, width: 4, height: 4 }, options: {} });
        const parsed = parseDashboard(file);

        expect(parsed.ok && parsed.dashboard.screens[0]!.tiles.at(-2)).toMatchObject({ type: 'action', options: { icon: 'solar-panel' }, tap: { kind: 'screen', screen: 'Solar' } });
        // With neither, as a screen's deletion leaves it (TA-5): still a valid tile, whose tap does nothing.
        expect(parsed.ok && parsed.dashboard.screens[0]!.tiles.at(-1)).toMatchObject({ type: 'action', options: {} });
    });
});

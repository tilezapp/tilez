import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TILE_OPTIONS_SCHEMAS, TileStyleSchema, BUILT_IN_STYLES, boundOptions, inheritedTileStyle, isBuiltInStyleName, nearestStyleShape, parseDashboard, pickStyle, readTileStyleFile, styleOptionProblems, styleOptions, styleParts, stylePresetsFor, stylesFor, ScreenTileSchema, tileFileForm, type ScreenTile } from '../src/index.ts';

const layout = { x: 1, y: 1, width: 2, height: 2 };
const VALUE_STYLES = stylePresetsFor('value');
const paths = (type: keyof typeof TILE_OPTIONS_SCHEMAS) : string[] => styleOptions(type).map((option) => option.path.join('.')).sort();
const bound = (type: keyof typeof TILE_OPTIONS_SCHEMAS) : string[] => boundOptions(type).map((path) => path.join('.')).sort();

describe('style presets: what a style may set (tile-styles.md TY-2)', () => {
    it('is every option but a data source\'s name, a command or what it sends, and a credential (the owner, 2026-11-09)', () => {
        expect(paths('switch')).toEqual(expect.arrayContaining(['onIcon', 'offIcon', 'onColor', 'offColor', 'onStyle.background', 'offStyle.radius']));
        expect(bound('switch')).toEqual(['source']);
        // A light's on and off styles, as a switch's (tile-layout.md TL-5).
        expect(paths('light')).toEqual(expect.arrayContaining(['icon', 'onStyle.background', 'offStyle.background']));
        expect(paths('action')).toEqual(['icon']);
        expect(bound('action')).toEqual(['argument', 'command', 'source']);
        expect(paths('status')).toEqual(['numberFormat', 'show']);
        expect(bound('status')).toEqual(['command', 'source', 'states']);
        expect(paths('video')).toEqual([]);
        expect(bound('video')).toEqual(['source', 'url']);
        expect(paths('text')).toEqual(['align', 'size', 'text', 'unit', 'valign', 'wrap']);
        expect(paths('table')).toEqual(expect.arrayContaining(['columns', 'boldFirstRow']));
        expect(bound('table')).toEqual(['rows']);
        expect(bound('graph')).toEqual(['graph.series']);
        expect(paths('graph')).toEqual(expect.arrayContaining(['graph.unit', 'graph.lineWidth', 'graph.numberFormat']));
    });

    it('goes into sub-objects and parts, and takes a thermostat\'s two ways together', () => {
        expect(paths('value')).toEqual(expect.arrayContaining(['unit', 'caption', 'transform', 'numberFormat', 'unitSize', 'styleRules', 'gauge.min', 'gauge.max', 'gauge.thresholds', 'gauge.colors', 'sparkline.color']));
        expect(bound('value')).toEqual(expect.arrayContaining(['source', 'sparkline.source']));
        expect(paths('value')).not.toContain('source');
        expect(styleOptions('value').find((option) => option.path.join('.') === 'unitSize')?.default).toBe(100);
        expect(paths('thermostat')).toEqual(expect.arrayContaining(['numberFormat', 'gauge.colors', 'temperature.numberFormat', 'setpoint.unit']));
        expect(bound('thermostat')).toEqual(expect.arrayContaining(['source', 'temperature.source', 'setpoint.command', 'mode.command']));
    });

    it('has the parts a style may add or take away: a value tile\'s gauge and sparkline', () => {
        expect(styleParts('value')).toEqual([{ path: ['gauge'], start: { min: 0, max: 100 } }, { path: ['sparkline'], start: {} }]);
        expect(styleParts('thermostat')).toEqual([]);
    });

    it('is checked in a style file: an option a style may not set, or one the type lacks, is refused', () => {
        const file = (options: Record<string, unknown>) => ({ id: 'mine', file: { name: 'Mine', order: 1, types: ['switch'], style: {}, options } });

        expect(readTileStyleFile(file({ onIcon: 'mug-hot', onColor: null })).options).toEqual({ onIcon: 'mug-hot', onColor: null });
        expect(() => readTileStyleFile(file({ source: 'other' }))).toThrow(/options.source names a data source, a command or a credential/);
        expect(() => readTileStyleFile(file({ onIconx: 'mug-hot' }))).toThrow(/options.onIconx is not an option of a switch tile/);
        expect(() => readTileStyleFile({ id: 'mine', file: { name: 'Mine', order: 1, style: {}, options: { onIcon: 'x' } } })).toThrow(/must be for one tile type/);
        expect(styleOptionProblems('value', { gauge: { min: 10, colors: 'red-green' }, sparkline: null, unit: 'W' })).toEqual([]);
        expect(styleOptionProblems('value', { sparkline: { source: 'other' } })).toEqual(['options.sparkline.source names a data source, a command or a credential: a style can\'t set it']);
    });
});

describe('style presets: the shape nearest a tile\'s (TY-10)', () => {
    it('is wide from √2 times as wide as high, tall from √2 times as high, else square', () => {
        expect(nearestStyleShape(3)).toBe('wide');
        expect(nearestStyleShape(1.5)).toBe('wide');
        expect(nearestStyleShape(1.3)).toBe('square');
        expect(nearestStyleShape(0.8)).toBe('square');
        expect(nearestStyleShape(0.6)).toBe('tall');
    });
});

describe('style presets: the built-in styles (TY-4)', () => {
    it('apply to every tile of the demo dashboards, which stay valid and keep what they show', () => {
        for (const file of ['demo-tablet.json', 'demo-phone.json']) {
            const parsed = parseDashboard(readFileSync(new URL(`../../../apps/app/src/assets/demo/${file}`, import.meta.url), 'utf8'));
            if (!parsed.ok) {
                throw new Error(parsed.issues.join('; '));
            }

            for (const tile of parsed.dashboard.screens.flatMap((screen) => screen.tiles)) {
                for (const style of [...stylePresetsFor(tile.type), undefined]) {
                    const { list, tile: applied } = pickStyle(parsed.dashboard.tileStyles, tile, style);

                    expect(TileStyleSchema.safeParse(inheritedTileStyle(list, applied)).success).toBe(true);
                    // As it is written to the file, it reads back.
                    expect(ScreenTileSchema.safeParse(tileFileForm(applied)).success, `${file} ${tile.id} ${style?.id ?? 'dashboard'}`).toBe(true);
                    expect(applied.layout).toEqual(tile.layout);
                }
            }
        }
    });

    it('are made for a shape where they need one, the trend behind the value for a wide tile (TY-10)', () => {
        expect(VALUE_STYLES.find((style) => style.id === 'trend-behind')?.shape).toBe('wide');
        expect(VALUE_STYLES.find((style) => style.id === 'dial')?.shape).toBe('square');
        expect(VALUE_STYLES.find((style) => style.id === 'unit-below')).toMatchObject({ id: 'unit-below' });
        expect(VALUE_STYLES.find((style) => style.id === 'unit-below')?.shape).toBeUndefined();
    });

    it('are the value tile\'s eight; other types and groups have none (the owner, 2026-11-30)', () => {
        const values = ['unit-below', 'trend-below', 'trend-behind', 'dial', 'ring', 'arc', 'bar', 'spark'];

        expect(BUILT_IN_STYLES.map((style) => [style.id, style.types])).toEqual(values.map((id) => [id, ['value']]));
        expect(stylePresetsFor('value').map((style) => style.id)).toEqual(values);

        for (const type of ['switch', 'group', 'thermostat', 'text'] as const) {
            expect(stylePresetsFor(type)).toEqual([]);
        }

        const list = [{ name: 'Mine', type: 'switch' as const, style: {}, options: {} }, { name: 'Other', type: 'value' as const, style: {}, options: {} }, { name: 'Any', style: {}, options: {} }];
        expect(stylePresetsFor('switch', list).map((style) => style.name)).toEqual(['Mine', 'Any']);
        // A built-in style the dashboard has is offered as the dashboard has it, in its place, with its id.
        const picked = stylePresetsFor('value', [{ name: 'Dial', type: 'value', style: { radius: 3 }, options: {} }]);
        expect(picked.find((style) => style.id === 'dial')).toMatchObject({ name: 'Dial', style: { radius: 3 } });
        expect(picked.filter((style) => style.name === 'Dial')).toHaveLength(1);
        expect(isBuiltInStyleName('value', 'Dial')).toBe(true);
        expect(isBuiltInStyleName('switch', 'Dial')).toBe(false);
    });

    it('that were removed stay with the dashboards that picked them, as styles of their own (QY-6)', () => {
        const list = [{ name: 'Left aligned', style: { titleAlign: 'left' as const }, options: {} }];
        const tile = ScreenTileSchema.parse({ type: 'switch', layout, styleName: 'Left aligned', dataSource: { connection: 'demo', params: { device: 'd' } } }) as ScreenTile;

        expect(inheritedTileStyle(list, tile)).toMatchObject({ titleAlign: 'left' });
        expect(stylePresetsFor('switch', list)).toEqual([{ name: 'Left aligned', type: 'switch', style: { titleAlign: 'left' }, options: {} }]);
        expect(isBuiltInStyleName('switch', 'Left aligned')).toBe(false);
    });

    // No built-in style is for every type since 2026-11-30; one of the library's, or a new file, may be.
    it('apply, those for every type, to the frame of a group and to a switch through one entry (TY-13)', () => {
        const forEveryType = [readTileStyleFile({ id: 'left', file: { name: 'Left aligned', order: 20, style: { titleAlign: 'left' }, options: {} } })];
        const [left] = stylesFor(forEveryType, 'switch');
        const group = ScreenTileSchema.parse({ type: 'group', label: 'Room', layout }) as ScreenTile;
        const grouped = pickStyle([], group, stylesFor(forEveryType, 'group')[0]);
        const switched = pickStyle(grouped.list, ScreenTileSchema.parse({ type: 'switch', layout, dataSource: { connection: 'demo', params: { device: 'd' } } }) as ScreenTile, left);

        expect(grouped.tile.styleName).toBe('Left aligned');
        expect(inheritedTileStyle(grouped.list, grouped.tile)).toMatchObject({ titleAlign: 'left' });
        expect(switched.list).toEqual(grouped.list);
        expect(switched.list[0]).toMatchObject({ name: 'Left aligned', style: { titleAlign: 'left' } });
        expect(switched.list[0]?.type).toBeUndefined();
        expect(inheritedTileStyle(switched.list, switched.tile)).toMatchObject({ titleAlign: 'left' });
    });

    it('have distinct ids and names', () => {
        expect(new Set(BUILT_IN_STYLES.map((style) => style.id)).size).toBe(BUILT_IN_STYLES.length);
        expect(new Set(BUILT_IN_STYLES.map((style) => style.name)).size).toBe(BUILT_IN_STYLES.length);
    });
});


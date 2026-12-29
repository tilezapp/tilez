import { describe, expect, it } from 'vitest';
import {
    deleteStyle,
    givenStyle,
    inheritedTileStyle,
    ownLookValues,
    partsAddedForEvery,
    parseDashboard,
    partsRemovedBy,
    pickStyle,
    renameStyle,
    replacesOwn,
    saveAsStyle,
    stylePresetsFor,
    typesWithDefaults,
    useForEveryTile,
    withTileStyles,
    withTypeDefaults,
    writeDashboard,
    type Dashboard,
    type ScreenTile,
    type StyleEntry,
    type TileOf,
} from '../src/index.ts';

// A dashboard's one list of styles (tile-styles.md TY-11 to TY-17).

const layout = { x: 1, y: 1, width: 2, height: 2 };
const source = (device: string) : Record<string, unknown> => ({ connection: 'demo', params: { device } });

/** A dashboard file with `tileStyles` and `tiles` on one screen, read. */
function read(tileStyles: unknown[] | undefined, tiles: Record<string, unknown>[]) : { text: string; dashboard: Dashboard } {
    const text = JSON.stringify({
        schemaVersion: 4,
        connections: { demo: { driver: 'demo', config: {} } },
        ...(tileStyles ? { tileStyles } : {}),
        screens: [{ name: 'Home', tiles: tiles.map((tile, index) => ({ id: `t${index + 1}`, layout, ...tile })) }],
    }, null, 4);
    const parsed = parseDashboard(text);
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return { text, dashboard: parsed.dashboard };
}

const tileOf = (dashboard: Dashboard, id: string) : ScreenTile => {
    const tile = dashboard.screens[0]?.tiles.find((each) => each.id === id);
    if (!tile) {
        throw new Error(id);
    }

    return tile;
};
const optionsOf = (dashboard: Dashboard, id: string) : Record<string, unknown> => (tileOf(dashboard, id) as TileOf<'switch'>).options as Record<string, unknown>;
const fileTiles = (text: string) : Record<string, unknown>[] => (JSON.parse(text) as { screens: { tiles: Record<string, unknown>[] }[] }).screens[0]?.tiles ?? [];

const LIST = [
    { style: { radius: 12, titleAlign: 'center' } },
    { type: 'switch', style: { titleAlign: 'left' }, options: { onIcon: 'mug-hot' } },
    { name: 'Coffee', type: 'switch', style: { background: '#1a2030' }, options: { offIcon: 'mug-saucer' } },
];

describe('the list of styles: reading (TY-11, TY-12)', () => {
    it('gives every tile the defaults, a type\'s tiles their type\'s, and a tile its named style, under its own values', () => {
        const { dashboard } = read(LIST, [
            { type: 'switch', dataSource: source('a') },
            { type: 'switch', styleName: 'Coffee', dataSource: source('b'), options: { onIcon: 'bolt' } },
            { type: 'light', dataSource: source('c') },
        ]);

        expect(optionsOf(dashboard, 't1')).toMatchObject({ onIcon: 'mug-hot', offIcon: 'toggle-large-off' });
        expect(optionsOf(dashboard, 't2')).toMatchObject({ onIcon: 'bolt', offIcon: 'mug-saucer' });
        expect(inheritedTileStyle(dashboard.tileStyles, tileOf(dashboard, 't1'))).toEqual({ radius: 12, titleAlign: 'left' });
        expect(inheritedTileStyle(dashboard.tileStyles, tileOf(dashboard, 't2'))).toEqual({ radius: 12, titleAlign: 'left', background: '#1a2030' });
        expect(inheritedTileStyle(dashboard.tileStyles, tileOf(dashboard, 't3'))).toEqual({ radius: 12, titleAlign: 'center' });
        expect(givenStyle(dashboard.tileStyles, tileOf(dashboard, 't2'))?.name).toBe('Coffee');
    });

    it('applies them top to bottom, a later one over an earlier one, whatever its kind', () => {
        const { dashboard } = read([
            { name: 'First', type: 'switch', options: { onIcon: 'bolt' } },
            { type: 'switch', options: { onIcon: 'plug' } },
            { style: { radius: 2 } },
            { style: { radius: 20 } },
        ], [{ type: 'switch', styleName: 'First', dataSource: source('a') }]);

        expect(optionsOf(dashboard, 't1').onIcon).toBe('plug');
        expect(inheritedTileStyle(dashboard.tileStyles, tileOf(dashboard, 't1')).radius).toBe(20);
    });

    it('takes null as the default again, and a named style for every type for its frame only', () => {
        const { dashboard } = read([
            { type: 'switch', options: { onColor: '#ff0000' } },
            { name: 'Plain', type: 'switch', options: { onColor: null } },
            { name: 'Round', style: { radius: 30 } },
        ], [
            { type: 'switch', styleName: 'Plain', dataSource: source('a') },
            { type: 'light', styleName: 'Round', dataSource: source('b') },
        ]);

        expect(optionsOf(dashboard, 't1').onColor).toBe('#ffff00');
        expect(inheritedTileStyle(dashboard.tileStyles, tileOf(dashboard, 't2'))).toEqual({ radius: 30 });
    });

    it('lets every entry add a part (an object) or take it away (null), named or not, and a tile take it away too (QY-5)', () => {
        const { dashboard } = read([
            { type: 'value', options: { gauge: { colors: 'blue-yellow-red' }, sparkline: null } },
            { name: 'Dial', type: 'value', options: { gauge: { min: 10, max: 30 } } },
            { name: 'Plain', type: 'value', options: { gauge: null } },
        ], [
            { type: 'value', dataSource: source('a') },
            { type: 'value', dataSource: source('b'), options: { gauge: { max: 50 }, sparkline: {} } },
            { type: 'value', styleName: 'Dial', dataSource: source('c') },
            { type: 'value', dataSource: source('d'), options: { gauge: null } },
            { type: 'value', styleName: 'Plain', dataSource: source('e') },
        ]);

        expect(optionsOf(dashboard, 't1').gauge).toMatchObject({ min: 0, max: 100, colors: 'blue-yellow-red' });
        expect(optionsOf(dashboard, 't1').sparkline).toBeUndefined();
        expect(optionsOf(dashboard, 't2')).toMatchObject({ gauge: { max: 50, colors: 'blue-yellow-red' }, sparkline: {} });
        expect(optionsOf(dashboard, 't3').gauge).toMatchObject({ min: 10, max: 30, colors: 'blue-yellow-red' });
        expect(optionsOf(dashboard, 't4').gauge).toBeUndefined();
        expect(optionsOf(dashboard, 't5').gauge).toBeUndefined();
    });

    it('takes a tile\'s own null out before the schema reads it, also without a list', () => {
        const { dashboard } = read(undefined, [{ type: 'value', dataSource: source('a'), options: { unitPosition: null, gauge: null } }]);

        expect(optionsOf(dashboard, 't1').gauge).toBeUndefined();
        expect(optionsOf(dashboard, 't1').unitPosition).toBe('right-top');
    });

    it('refuses a list that is not one: options without a type, an option a style may not set, a shape without a name, a name twice', () => {
        const issues = (tileStyles: unknown[]) : string[] => {
            const parsed = parseDashboard({ schemaVersion: 4, tileStyles, screens: [{ name: 'Home', tiles: [] }], connections: {} });

            return parsed.ok ? [] : parsed.issues;
        };

        expect(issues([{ options: { onIcon: 'x' } }]).join()).toMatch(/options belong to one tile type/);
        expect(issues([{ type: 'switch', options: { source: 'other' } }]).join()).toMatch(/options.source names a data source/);
        expect(issues([{ type: 'switch', options: { onIconx: 'x' } }]).join()).toMatch(/options.onIconx is not an option of a switch tile/);
        expect(issues([{ shape: 'wide', style: {} }]).join()).toMatch(/only a named style has a shape/);
        expect(issues([{ name: 'A', type: 'switch' }, { name: 'a', type: 'switch' }]).join()).toMatch(/a style "a" for switch tiles is there already/);
        expect(issues([{ name: 'A', type: 'switch' }, { name: 'A', type: 'light' }, { name: 'A' }])).toEqual([]);
    });
});

describe('the list of styles: writing (TY-12, TY-14)', () => {
    it('writes a tile\'s own values only, and nothing new for a dashboard that did not change', () => {
        const { text, dashboard } = read(LIST, [{ type: 'switch', dataSource: source('a'), options: { offIcon: 'plug' } }]);
        const written = writeDashboard(text, dashboard);

        expect(fileTiles(written)[0]?.options).toEqual({ offIcon: 'plug' });
        expect(JSON.parse(written).tileStyles).toEqual(LIST);
        expect(writeDashboard(written, dashboard)).toBe(written);
    });

    it('keeps a tile following the list: one changed changes the tiles that left its values out, not their own', () => {
        const { text, dashboard } = read(LIST, [
            { type: 'switch', dataSource: source('a') },
            { type: 'switch', dataSource: source('b'), options: { onIcon: 'bolt' } },
        ]);
        const list = (dashboard.tileStyles ?? []).map((entry) => (entry.type === 'switch' && entry.name === undefined ? { ...entry, options: { onIcon: 'plug' } } : entry));
        const edited = withTileStyles(dashboard, list);

        expect(optionsOf(edited, 't1').onIcon).toBe('plug');
        expect(optionsOf(edited, 't2').onIcon).toBe('bolt');

        const written = writeDashboard(text, edited);
        expect(fileTiles(written)[0]?.options).toBeUndefined();
        expect(fileTiles(written)[1]?.options).toEqual({ onIcon: 'bolt' });
        expect((JSON.parse(written) as { tileStyles: StyleEntry[] }).tileStyles[1]).toEqual({ type: 'switch', style: { titleAlign: 'left' }, options: { onIcon: 'plug' } });
    });

    it('writes a value a tile sets to what the list gives as the list\'s, so that it follows the list from then on', () => {
        const { text, dashboard } = read(LIST, [{ type: 'switch', dataSource: source('a'), options: { onIcon: 'bolt' } }]);
        const tile = tileOf(dashboard, 't1') as TileOf<'switch'>;
        const edited = { ...dashboard, screens: [{ ...dashboard.screens[0]!, tiles: [{ ...tile, options: { ...tile.options, onIcon: 'mug-hot' } }] }] };

        expect(fileTiles(writeDashboard(text, edited))[0]?.options).toBeUndefined();
    });
});

describe('the list of styles: a part the list gives, taken away (TY-12, QY-5)', () => {
    it('writes null for it, and nothing for a tile that has it as the list gives it', () => {
        const { text, dashboard } = read([{ type: 'value', options: { gauge: { colors: 'red-green' } } }], [
            { type: 'value', dataSource: source('a') },
            { type: 'value', dataSource: source('b'), options: { gauge: null } },
        ]);
        const written = writeDashboard(text, dashboard);

        expect(fileTiles(written)[0]?.options).toBeUndefined();
        expect(fileTiles(written)[1]?.options).toEqual({ gauge: null });
        expect(writeDashboard(written, dashboard)).toBe(written);
    });

    it('lets a tile with null have the part again when it picks a style that adds one', () => {
        const { dashboard } = read([
            { type: 'value', options: { gauge: { colors: 'red-green' } } },
            { name: 'Dial', type: 'value', options: { gauge: { max: 30 } } },
        ], [{ type: 'value', dataSource: source('a'), options: { gauge: null } }]);
        const offered = stylePresetsFor('value', dashboard.tileStyles).find((each) => each.name === 'Dial');
        const picked = pickStyle(dashboard.tileStyles, tileOf(dashboard, 't1'), offered);

        expect((picked.tile as TileOf<'value'>).options.gauge).toMatchObject({ max: 30, colors: 'red-green' });
    });
});

describe('the list of styles: picking a style (TY-13)', () => {
    const value = (options: Record<string, unknown> = {}) : Record<string, unknown> => ({ type: 'value', dataSource: source('a'), options });
    const VALUE_STYLES = stylePresetsFor('value');
    const style = (id: string) => VALUE_STYLES.find((each) => each.id === id);

    it('adds a built-in style to the list once, links the tile to it, and takes away the tile\'s own values the style sets', () => {
        const { dashboard } = read([{ style: { radius: 12 } }], [value({ unitPosition: 'right-center', unit: 'W' })]);
        const tile = { ...tileOf(dashboard, 't1'), style: { radius: 2 } } as ScreenTile;
        const { list, tile: picked } = pickStyle(dashboard.tileStyles, tile, style('unit-below'));

        expect(list).toHaveLength(2);
        expect(list[1]).toMatchObject({ name: 'Unit below', type: 'value', options: { unitPosition: 'below' } });
        expect(picked).toMatchObject({ styleName: 'Unit below', options: { unitPosition: 'below', unit: 'W' } });
        expect(picked.style).toBeUndefined();
        expect(pickStyle(list, picked, style('unit-below')).list).toHaveLength(2);
    });

    it('lets the built-in gauges replace each other\'s coloring: Dial after Ring is Dial\'s', () => {
        const { dashboard } = read(undefined, [value()]);
        const ringed = pickStyle(dashboard.tileStyles, tileOf(dashboard, 't1'), style('ring'));
        const dialled = pickStyle(ringed.list, ringed.tile, style('dial')).tile as TileOf<'value'>;

        expect((ringed.tile as TileOf<'value'>).options.gauge).toMatchObject({ coloring: 'single', color: '#4fb3ff', min: 0, max: 100 });
        expect(dialled.options.gauge).toMatchObject({ colors: 'red-green', min: 0, max: 100 });
        expect(dialled.options.gauge?.color).toBeUndefined();
        expect(dialled.options.gauge?.coloring).toBeUndefined();
    });

    it('as "The dashboard\'s style", takes away the named style, the tile\'s own style and its own values the type\'s defaults set', () => {
        const { dashboard } = read([{ type: 'value', options: { unit: '°C' } }], [value({ unit: 'W', unitSize: 150, gauge: { max: 40 } })]);
        const dialled = pickStyle(dashboard.tileStyles, { ...tileOf(dashboard, 't1'), style: { radius: 3 } } as ScreenTile, style('dial'));
        const back = pickStyle(dialled.list, dialled.tile, undefined).tile as TileOf<'value'>;

        expect(back.styleName).toBeUndefined();
        expect(back.style).toBeUndefined();
        expect(back.options).toMatchObject({ unit: '°C', unitSize: 150, gauge: { max: 40, colors: 'red-green' } });
    });

    it('says beforehand what it replaces of the tile\'s own, and which parts it takes away', () => {
        const { dashboard } = read(undefined, [value({ gauge: { max: 50 } }), value({ unitPosition: 'right-center' }), value()]);

        expect(partsRemovedBy(dashboard.tileStyles, tileOf(dashboard, 't1'), style('trend-behind'))).toEqual(['gauge']);
        expect(partsRemovedBy(dashboard.tileStyles, tileOf(dashboard, 't3'), style('trend-behind'))).toEqual([]);
        expect(replacesOwn(dashboard.tileStyles, tileOf(dashboard, 't2'), style('unit-below'))).toBe(true);
        expect(replacesOwn(dashboard.tileStyles, tileOf(dashboard, 't3'), style('unit-below'))).toBe(false);
        expect(replacesOwn(dashboard.tileStyles, { ...tileOf(dashboard, 't3'), style: { radius: 2 } } as ScreenTile, style('unit-below'))).toBe(true);
    });
});

describe('the list of styles: a tile\'s own named styles (TY-13)', () => {
    it('saves a tile as a style that gives it its look, and links it; editing the style changes every tile that has it', () => {
        const { dashboard } = read(undefined, [
            { type: 'switch', dataSource: source('a'), style: { radius: 9 }, options: { onIcon: 'mug-hot', onColor: '#ff8800' } },
            { type: 'switch', dataSource: source('b') },
        ]);
        const saved = saveAsStyle(dashboard.tileStyles, tileOf(dashboard, 't1'), 'Coffee', 'square');

        expect(saved.list).toEqual([{ name: 'Coffee', type: 'switch', shape: 'square', style: { radius: 9 }, options: { onIcon: 'mug-hot', onColor: '#ff8800' } }]);
        expect(saved.tile.styleName).toBe('Coffee');
        expect(saved.tile.style).toBeUndefined();
        expect((saved.tile as TileOf<'switch'>).options).toMatchObject({ onIcon: 'mug-hot', onColor: '#ff8800' });

        const given = pickStyle(saved.list, tileOf(dashboard, 't2'), stylePresetsFor('switch', saved.list).find((each) => each.name === 'Coffee'));
        expect((given.tile as TileOf<'switch'>).options).toMatchObject({ onIcon: 'mug-hot', onColor: '#ff8800' });

        const both: Dashboard = { ...dashboard, tileStyles: saved.list, screens: [{ ...dashboard.screens[0]!, tiles: [saved.tile, given.tile] }] };
        const edited = withTileStyles(both, [{ ...saved.list[0]!, options: { onIcon: 'bolt', onColor: '#ff8800' } }]);
        expect(optionsOf(edited, 't1').onIcon).toBe('bolt');
        expect(optionsOf(edited, 't2').onIcon).toBe('bolt');
    });

    it('renames a style on the tiles that have it, and deletes one leaving them as they look', () => {
        const { dashboard } = read([{ name: 'Coffee', type: 'switch', style: { radius: 9 }, options: { onIcon: 'mug-hot' } }], [
            { type: 'switch', styleName: 'Coffee', dataSource: source('a') },
            { type: 'switch', dataSource: source('b') },
        ]);
        const renamed = renameStyle(dashboard, 'switch', 'Coffee', 'Tea');

        expect(tileOf(renamed, 't1').styleName).toBe('Tea');
        expect(renamed.tileStyles?.[0]?.name).toBe('Tea');

        const deleted = deleteStyle(renamed, 'switch', 'Tea');
        expect(deleted.tileStyles).toBeUndefined();
        expect(tileOf(deleted, 't1')).toMatchObject({ style: { radius: 9 }, options: { onIcon: 'mug-hot' } });
        expect(tileOf(deleted, 't1').styleName).toBeUndefined();
    });
});

describe('the list of styles: the defaults in the editor (TY-15)', () => {
    it('"Use for every switch" makes a tile\'s look its type\'s defaults, which its siblings then follow', () => {
        const { dashboard } = read([{ style: { radius: 12 } }, { name: 'Coffee', type: 'switch' }], [
            { type: 'switch', dataSource: source('a'), style: { titleAlign: 'left' }, options: { onIcon: 'mug-hot' } },
            { type: 'switch', dataSource: source('b') },
        ]);
        const used = useForEveryTile(dashboard, tileOf(dashboard, 't1'));

        expect(used.tileStyles).toEqual([{ style: { radius: 12 }, options: {} }, { type: 'switch', style: { titleAlign: 'left' }, options: { onIcon: 'mug-hot' } }, { name: 'Coffee', type: 'switch', style: {}, options: {} }]);
        expect(tileOf(used, 't1').style).toBeUndefined();
        expect(optionsOf(used, 't1').onIcon).toBe('mug-hot');
        expect(optionsOf(used, 't2').onIcon).toBe('mug-hot');
        expect(typesWithDefaults(used.tileStyles)).toEqual(['switch']);
    });

    it('takes only the values ticked: the others stay the tile\'s own, spread to no other tile, and Clear leaves them (the owner, 2026-11-09)', () => {
        const { dashboard } = read(undefined, [
            { type: 'value', dataSource: source('a'), style: { radius: 9 }, options: { numberFormat: '0.0', unit: '°C', caption: 'Garden', unitSize: 150 } },
            { type: 'value', dataSource: source('b'), options: { unit: 'W' } },
        ]);
        const values = ownLookValues(dashboard.tileStyles, tileOf(dashboard, 't1'));

        expect(values.map((value) => value.key)).toEqual(['style.radius', 'options.numberFormat', 'options.unit', 'options.unitSize', 'options.caption']);
        expect(values.find((value) => value.key === 'options.unitSize')).toEqual({ key: 'options.unitSize', label: 'Unit size', value: 150 });

        const used = useForEveryTile(dashboard, tileOf(dashboard, 't1'), ['style.radius', 'options.unitSize']);
        expect(used.tileStyles).toEqual([{ type: 'value', style: { radius: 9 }, options: { unitSize: 150 } }]);
        expect(optionsOf(used, 't1')).toMatchObject({ unit: '°C', caption: 'Garden', numberFormat: '0.0', unitSize: 150 });
        expect(optionsOf(used, 't2')).toMatchObject({ unit: 'W', unitSize: 150 });
        expect(optionsOf(used, 't2').caption).toBeUndefined();

        const cleared = withTileStyles(used, withTypeDefaults(used.tileStyles, 'value', {}));
        expect(optionsOf(cleared, 't1')).toMatchObject({ unit: '°C', caption: 'Garden', numberFormat: '0.0', unitSize: 100 });
    });

    it('names the parts a gauge\'s value in the type\'s style gives tiles that have none (the owner, 2026-11-10)', () => {
        const { dashboard } = read(undefined, [
            { type: 'value', dataSource: source('a'), options: { unit: '°C', gauge: { max: 40, colors: 'blue-yellow-red' } } },
            { type: 'value', dataSource: source('b'), options: { unit: 'W' } },
        ]);
        const tile = tileOf(dashboard, 't1');

        expect(partsAddedForEvery(dashboard, tile, ['options.gauge.colors'])).toEqual(['gauge']);
        expect(partsAddedForEvery(dashboard, tile, ['options.unit'])).toEqual([]);
        expect(optionsOf(useForEveryTile(dashboard, tile, ['options.gauge.colors']), 't2').gauge).toMatchObject({ min: 0, max: 100, colors: 'blue-yellow-red' });
    });

    it('writes a tile without what it gave its type, so that it follows a later change of the type\'s style once read again', () => {
        const { text, dashboard } = read(undefined, [{ type: 'value', dataSource: source('a'), options: { unit: '°C', unitSize: 150 } }]);
        const used = useForEveryTile(dashboard, tileOf(dashboard, 't1'), ['options.unitSize']);
        const written = writeDashboard(text, used);

        expect(fileTiles(written)[0]?.options).toEqual({ unit: '°C' });

        const reread = parseDashboard(written);
        if (!reread.ok) {
            throw new Error(reread.issues.join('; '));
        }
        const changed = withTileStyles(reread.dashboard, [{ type: 'value', style: {}, options: { unitSize: 200 } }]);
        expect(optionsOf(changed, 't1')).toMatchObject({ unit: '°C', unitSize: 200 });
    });

    it('writes the defaults into the last entry of their kind, or a new one before the first named style', () => {
        const list: StyleEntry[] = [{ style: { radius: 1 }, options: {} }, { name: 'A', style: {}, options: {} }, { style: { radius: 2 }, options: {} }];

        expect(withTypeDefaults(list, undefined, { radius: 5 })).toEqual([{ name: 'A', style: {}, options: {} }, { style: { radius: 5 }, options: {} }]);
        expect(withTypeDefaults([{ name: 'A', style: {}, options: {} }], 'switch', { radius: 5 })).toEqual([{ type: 'switch', style: { radius: 5 }, options: {} }, { name: 'A', style: {}, options: {} }]);
        expect(withTypeDefaults([{ type: 'switch', style: { radius: 5 }, options: {} }], 'switch', {})).toEqual([]);
    });
});

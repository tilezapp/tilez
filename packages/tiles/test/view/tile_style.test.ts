import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import { tableTileContent, type TableTile } from '../../src/tiles/table/table_tile.ts';
import { valueTileContent, type ValueTile } from '../../src/tiles/value/value_tile.ts';
import { captionOfRules, DEFAULT_TILE_STYLE, styleOfRules, tileStyleOf } from '../../src/view/tile_style.ts';

// A tile's style (dashboard-editor spec §5.9, TS-1, TS-2; T-2, T-3).

const layout = { x: 1, y: 1, width: 4, height: 4 };

describe('tile style', () => {
    it("is the tile's own over the dashboard's, property by property, over the defaults", () => {
        expect(tileStyleOf({ background: '#111111', text: '#eeeeee', padding: 8 }, { text: '#ff0000', border: undefined, padding: 0 })).toEqual({ ...DEFAULT_TILE_STYLE, background: '#111111', text: '#ff0000', padding: 0 });
        expect(tileStyleOf({ border: '#ff0000' }, { border: 'none' }).border).toBe('none');
        expect(tileStyleOf(undefined, undefined)).toEqual(DEFAULT_TILE_STYLE);
    });

    it("has the owner's defaults: the legacy tile (TS-1)", () => {
        expect(DEFAULT_TILE_STYLE).toEqual({ background: '#151515', padding: 5, radius: 4, border: 'none', borderWidth: 2, title: '#ffffe0', titleHeight: 26, titleBackground: 'none', titleUppercase: true, titleAlign: 'center', titlePosition: 'top', gaugeStyle: 'ticks', valueAlign: 'center', captionSize: 60, captionColor: '#808080', iconPosition: 'top-right', iconSize: 30, iconBackground: 'none', iconRadius: 0, iconMargin: 0, showBackground: true, shadow: false, shadowColor: '#30000000', shadowX: 0, shadowY: 0, shadowBlur: 2 });
    });

    it("give the text color to what has none of its own, and leave a tile type's own colors (T-3)", () => {
        const plain = TileSchema.parse({ type: 'value', layout, options: { gauge: { max: 10, secondary: { source: 's' } } } }) as ValueTile;
        const colored = TileSchema.parse({ type: 'value', layout, options: { color: '#00ff00' } }) as ValueTile;

        expect(valueTileContent(plain, { value: 1 }, { textColor: '#ffffe0' })).toMatchObject({ color: '#ffffe0', gauge: { iconColor: '#ffffe0', secondaryColor: '#ffffe0' } });
        expect(valueTileContent(colored, { value: 1 }, { textColor: '#ffffe0' }).color).toBe('#00ff00');
        expect(valueTileContent(plain, { value: 1 }).color).toBe('#ffffff');
    });

    it("color a table's labels and texts, and its readings without a color", () => {
        const table = TileSchema.parse({ type: 'table', layout, options: { columns: [{ label: 'A' }, { label: 'B' }], rows: [['x', { source: 'n', color: '#ff0000' }]] } }) as TableTile;
        const content = tableTileContent(table, [{ value: 1 }], 'en', '#cccccc');

        expect(content.map((row) => row.map((cell) => cell.color))).toEqual([['#cccccc', '#cccccc'], ['#cccccc', '#ff0000']]);
    });

    it("applies every style rule that holds for the value, top to bottom, a later one over an earlier one (dashboard-editor SR-2)", () => {
        // The owner's example in #15.
        const rules = [
            { when: 'value > 5', style: { background: '#ffff00' } },
            { when: 'value > 10', style: { background: '#ff0000', border: '#ff0000', text: '#ffffff' } },
        ];

        expect(styleOfRules(rules, 3)).toBeUndefined();
        expect(styleOfRules(rules, 7)).toEqual({ background: '#ffff00' });
        expect(styleOfRules(rules, 12)).toEqual({ background: '#ff0000', border: '#ff0000', text: '#ffffff' });
        // A later rule changes only what it sets.
        expect(styleOfRules([...rules, { when: 'value >= 12 and value < 13', style: { border: 'none' } }], 12)).toEqual({ background: '#ff0000', border: 'none', text: '#ffffff' });
    });

    it('applies no rule without a value, nor one whose condition cannot be worked out', () => {
        const rules = [{ when: 'value > 5', style: { background: '#ffff00' } }];

        expect(styleOfRules(rules, null)).toBeUndefined();
        expect(styleOfRules([{ when: 'other > 1', style: { background: '#ff0000' } }, ...rules], 7)).toEqual({ background: '#ffff00' });
        expect(styleOfRules([{ when: 'value >', style: { background: '#ff0000' } }], 7)).toBeUndefined();
        expect(styleOfRules([{ when: 'value / 0 > 1', style: { background: '#ff0000' } }], 0)).toBeUndefined();
        expect(styleOfRules([], 7)).toBeUndefined();
    });

    it('gives the caption of the last rule that holds and has one (SR-8)', () => {
        const rules = [
            { when: 'value < 19', style: {}, caption: 'Cold' },
            { when: 'value >= 19', style: {}, caption: 'Comfortable' },
            { when: 'value >= 25', style: { text: '#ff8a3d' } },
            { when: 'value >= 27', style: {}, caption: 'Warm' },
        ];

        expect(captionOfRules(rules, 18)).toBe('Cold');
        // A later rule without a caption leaves the earlier one's.
        expect(captionOfRules(rules, 26)).toBe('Comfortable');
        expect(captionOfRules(rules, 28)).toBe('Warm');
        expect(captionOfRules(rules, null)).toBeUndefined();
        expect(captionOfRules([{ when: 'value > 100', style: {}, caption: 'Hot' }], 20)).toBeUndefined();
    });
});

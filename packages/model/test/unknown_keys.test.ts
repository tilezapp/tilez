import { describe, expect, it } from 'vitest';
import { unknownTileKeys } from '../src/unknown_keys.ts';

// A tile's keys that the file format does not have (tile-json.md TJ-7).

const LAYOUT = { x: 1, y: 1, width: 2, height: 2 };

describe('the keys a tile does not have (TJ-7)', () => {
    it('finds none in a tile as the file writes it', () => {
        expect(unknownTileKeys({ type: 'text', label: 'Note', layout: LAYOUT, options: { text: 'Hi', size: 20 }, style: { background: '#000000' } })).toEqual([]);
        expect(unknownTileKeys({ type: 'value', label: 'Temp', layout: LAYOUT, dataSource: { connection: 'hub', params: { device: '7', anything: 1 } }, options: { unit: '°C', styleRules: [{ when: 'value > 25', caption: 'Hot' }] } })).toEqual([]);
        expect(unknownTileKeys({ type: 'group', label: 'Living', layout: LAYOUT })).toEqual([]);
    });

    it("finds a misspelled option, a key at the top, in the style and in a list's items", () => {
        expect(unknownTileKeys({ type: 'text', layout: LAYOUT, options: { text: 'Hi', textSize: 28 } })).toEqual(['options.textSize']);
        expect(unknownTileKeys({ type: 'text', layout: LAYOUT, lable: 'Note' })).toEqual(['lable']);
        expect(unknownTileKeys({ type: 'text', layout: LAYOUT, style: { backgroundColour: '#000' } })).toEqual(['style.backgroundColour']);
        expect(unknownTileKeys({ type: 'value', layout: LAYOUT, options: { styleRules: [{ when: 'value > 1', captoin: 'x' }] } })).toEqual(['options.styleRules.0.captoin']);
    });

    it("judges by the tile's own type: a text tile's option on a value tile is unknown", () => {
        expect(unknownTileKeys({ type: 'value', layout: LAYOUT, options: { wrap: true } })).toEqual(['options.wrap']);
    });

    it('leaves alone what a record or a free value holds: a data source\'s params', () => {
        expect(unknownTileKeys({ type: 'light', layout: LAYOUT, dataSource: { connection: 'hub', params: { whatever: { deep: 1 } } } })).toEqual([]);
    });
});

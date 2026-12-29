import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import { textTileContent, valueAsText, type TextTile } from '../../../src/tiles/text/text_tile.ts';

// The text tile (docs/specs/text-tile.md, issue #22).

const layout = { x: 1, y: 1, width: 8, height: 4 };
const textTile = (extra: Record<string, unknown>) : TextTile => TileSchema.parse({ type: 'text', label: 'NOTE', layout, ...extra }) as TextTile;
const source = { connection: 'hub', params: { device: '7', attribute: 'mode' } };

describe('text tile', () => {
    it('shows its own text, 20 pixels, centered both ways, wrapped, in the text color, by default (TX-2 to TX-4)', () => {
        expect(textTileContent(textTile({ options: { text: 'Back at six' } }), undefined, 'en', '#ffffe0')).toEqual({ text: 'Back at six', color: '#ffffe0', size: 20, align: 'center', valign: 'center', wrap: true });
        expect(textTileContent(textTile({}), undefined, 'en').text).toBe('');
    });

    it('shows its source\'s value where it has a data source, its own text where it has none (TX-2)', () => {
        expect(textTileContent(textTile({ dataSource: source, options: { text: 'unused' } }), 'heat', 'en').text).toBe('heat');
        expect(textTileContent(textTile({ dataSource: source }), undefined, 'en').text).toBe('-');
        // A source named in the options that the tile does not have: its own text.
        expect(textTileContent(textTile({ options: { text: 'own', source: 'other' } }), 'heat', 'en').text).toBe('own');
    });

    it('shows its unit after a reading\'s number, not after words, none, or its own text (TX-7)', () => {
        expect(textTileContent(textTile({ dataSource: source, options: { unit: 'W' } }), 25, 'en').text).toBe('25 W');
        expect(textTileContent(textTile({ dataSource: source, options: { unit: 'W' } }), 'heat', 'en').text).toBe('heat');
        expect(textTileContent(textTile({ dataSource: source, options: { unit: 'W' } }), undefined, 'en').text).toBe('-');
        expect(textTileContent(textTile({ options: { text: 'Back at six', unit: 'W' } }), undefined, 'en').text).toBe('Back at six');
        expect(textTileContent(textTile({ dataSource: source }), 25, 'en').text).toBe('25');
    });

    it('says numbers in up to two decimals in the device\'s way, and on and off in words', () => {
        expect(valueAsText(21.456, 'en')).toBe('21.46');
        expect(valueAsText(21.5, 'nl-BE')).toBe('21,5');
        expect(valueAsText(true, 'en')).toBe('On');
        expect(valueAsText(false, 'en')).toBe('Off');
        expect(valueAsText(null, 'en')).toBe('-');
    });

    it('shows nothing for a whole device or a list of records, not "[object Object]"', () => {
        expect(valueAsText({ switch: 'on', power: 640 }, 'en')).toBe('-');
        expect(valueAsText([{ name: 'glass' }, { name: 'paper' }], 'en')).toBe('-');
        expect(valueAsText(['glass', 'paper'], 'en')).toBe('glass,paper');
        expect(textTileContent(textTile({ dataSource: source, options: { unit: 'W' } }), { power: 640 }, 'en').text).toBe('-');
    });

    it('takes its size, alignments and wrapping, and refuses what is none of them (TX-4)', () => {
        const content = textTileContent(textTile({ options: { text: 'x', size: 36, align: 'left', valign: 'bottom', wrap: false } }), undefined, 'en');

        expect(content).toMatchObject({ size: 36, align: 'left', valign: 'bottom', wrap: false });
        expect(() => textTile({ options: { align: 'justify' } })).toThrow();
        expect(() => textTile({ options: { size: 0 } })).toThrow();
    });
});

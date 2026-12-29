import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import { TABLE_SPACING, tableCellRects, tableLines, tableSources, tableTextSize, tableTileContent, type TableTile } from '../../../src/tiles/table/table_tile.ts';

function tableTile() : TableTile {
    return TileSchema.parse({
        type: 'table',
        label: 'ROOMS',
        layout: { x: 1, y: 1, width: 10, height: 6 },
        options: {
            columns: [{ label: 'Room', width: 2 }, { label: 'Temp' }, { label: 'kW' }],
            rows: [
                ['Office', { source: 'office', numberFormat: '0.0', transform: 'ctof(value)', color: '#ffcc00' }, { source: 'power', numberFormat: '0.00', transform: 'value/1000' }],
                ['Bath', { source: 'bath', numberFormat: '0.0' }, '-'],
            ],
        },
    }) as TableTile;
}

describe('table tile (legacy TableComponent)', () => {
    it('lists the cells\' sources in reading order', () => {
        expect(tableSources(tableTile())).toEqual([undefined, 'office', 'power', undefined, 'bath', undefined]);
    });

    it('shows the labels, fixed text, and numbers transformed and formatted', () => {
        const content = tableTileContent(tableTile(), [{ value: 20 }, { value: 1534 }, { value: null }], 'en');

        expect(content.map((row) => row.map((cell) => cell.text))).toEqual([
            ['Room', 'Temp', 'kW'],
            ['Office', '68.0', '1.53'],
            ['Bath', '-', '-'],
        ]);
        expect(content[1]![1]!.color).toBe('#ffcc00');
        expect(content[1]![2]!.color).toBe('#ffffff');
    });

    it('places columns by weight and rows of equal height, 10 apart', () => {
        const rects = tableCellRects([2, 1, 1], 3, 420, 320);

        expect(rects[0]![0]).toEqual({ left: 0, top: 0, width: 200, height: 100 });
        expect(rects[2]![2]).toEqual({ left: 200 + TABLE_SPACING + 100 + TABLE_SPACING, top: 220, width: 100, height: 100 });
    });

    it('has no bold labels and no lines unless asked (TT-2, TT-3)', () => {
        expect(tableTile().options).toMatchObject({ boldFirstRow: false, rowLines: 'none', columnLines: 'none' });
    });

    it('gives every text one size, the smallest that fits, empty cells left out (TT-1)', () => {
        const content = tableTileContent(tableTile(), [{ value: 20 }, { value: 1534 }, { value: null }], 'en');
        const rects = tableCellRects([2, 1, 1], 3, 420, 320);
        // A text fits at its box's width per letter, capped by its height.
        const fit = (text: string, box: { width: number; height: number }) : number => Math.min(box.height, box.width / text.length);

        // "Office" in the 200 px column: 33; "68.0" and "1.53" in 100 px: 25.
        expect(tableTextSize(content, rects, false, fit)).toBe(25);
        expect(tableTextSize([[{ text: '', color: '' }]], rects, false, fit)).toBeUndefined();
    });

    it('measures the labels in bold with boldFirstRow, and only them (TT-2)', () => {
        const content = tableTileContent(tableTile(), [{ value: 20 }, { value: 1534 }, { value: null }], 'en');
        const rects = tableCellRects([2, 1, 1], 3, 420, 320);
        const bold: string[] = [];
        tableTextSize(content, rects, true, (text, box, isBold) => {
            if (isBold) {
                bold.push(text);
            }

            return box.height;
        });

        expect(bold).toEqual(['Room', 'Temp', 'kW']);
    });

    it('draws lines in the middle of the gaps: after the first row or column, or after each (TT-3, TT-4)', () => {
        const rects = tableCellRects([2, 1, 1], 3, 420, 320);

        expect(tableLines(rects, 'none', 'none')).toEqual([]);
        expect(tableLines(rects, 'first', 'none')).toEqual([{ y: 105 }]);
        expect(tableLines(rects, 'all', 'first')).toEqual([{ y: 105 }, { y: 215 }, { x: 205 }]);
        expect(tableLines(rects, 'none', 'all')).toEqual([{ x: 205 }, { x: 315 }]);
        // One row and one column: nothing to divide.
        expect(tableLines(tableCellRects([1], 1, 100, 100), 'all', 'all')).toEqual([]);
    });

    it('refuses a row with a cell too few', () => {
        const parse = () => TileSchema.parse({ type: 'table', layout: { x: 1, y: 1, width: 4, height: 4 }, options: { columns: [{ label: 'A' }, { label: 'B' }], rows: [['x']] } });
        expect(parse).toThrow('has 1 cells for 2 columns');
    });
});

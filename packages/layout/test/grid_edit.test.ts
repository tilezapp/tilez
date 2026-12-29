import { describe, expect, it } from 'vitest';
import {
    lowestResizedRow,
    makeRoom,
    minimumSpan,
    moveOnScrollingGrid,
    moveRect,
    overlaps,
    removeEmptyRows,
    resizeOnScrollingGrid,
    resizeRect,
    type CellRect,
} from '../src/grid_edit.ts';

const rect = (x: number, y: number, width: number, height: number) : CellRect => ({ x, y, width, height });
const FIXED = { columns: 48, rows: 48 };
const PHONE = { columns: 4 };

function noOverlaps(rects: readonly CellRect[]) : boolean {
    return rects.every((a, i) => rects.every((b, j) => i === j || !overlaps(a, b)));
}

describe('minimumSpan', () => {
    it('is 2 × 2 on the legacy grid and 1 × 1 on a phone grid', () => {
        expect(minimumSpan(FIXED)).toEqual({ width: 2, height: 2 });
        expect(minimumSpan(PHONE)).toEqual({ width: 1, height: 1 });
        expect(minimumSpan({ columns: 48 })).toEqual({ width: 2, height: 2 });
    });
});

describe('moveRect', () => {
    it('moves by cells and stays inside a fixed grid', () => {
        expect(moveRect(rect(10, 10, 4, 4), 3, -2, FIXED)).toEqual(rect(13, 8, 4, 4));
        expect(moveRect(rect(46, 1, 3, 3), 5, -5, FIXED)).toEqual(rect(46, 1, 3, 3));
        expect(moveRect(rect(1, 46, 3, 3), -1, 9, FIXED)).toEqual(rect(1, 46, 3, 3));
    });

    it('has no bottom on a scrolling grid', () => {
        expect(moveRect(rect(1, 1, 2, 2), 0, 40, PHONE)).toEqual(rect(1, 41, 2, 2));
        expect(moveRect(rect(3, 1, 2, 2), 5, 0, PHONE)).toEqual(rect(3, 1, 2, 2));
    });
});

describe('resizeRect', () => {
    it('keeps the opposite corner', () => {
        expect(resizeRect(rect(10, 10, 4, 4), 'bottom-right', 2, 3, FIXED, minimumSpan(FIXED))).toEqual(rect(10, 10, 6, 7));
        expect(resizeRect(rect(10, 10, 4, 4), 'top-left', -2, -1, FIXED, minimumSpan(FIXED))).toEqual(rect(8, 9, 6, 5));
        expect(resizeRect(rect(10, 10, 4, 4), 'top-right', 1, 1, FIXED, minimumSpan(FIXED))).toEqual(rect(10, 11, 5, 3));
    });

    it('stops at the smallest size and at the grid edges', () => {
        expect(resizeRect(rect(10, 10, 4, 4), 'bottom-right', -9, -9, FIXED, minimumSpan(FIXED))).toEqual(rect(10, 10, 2, 2));
        expect(resizeRect(rect(10, 10, 4, 4), 'top-left', 9, 9, FIXED, minimumSpan(FIXED))).toEqual(rect(12, 12, 2, 2));
        expect(resizeRect(rect(45, 45, 4, 4), 'bottom-right', 9, 9, FIXED, minimumSpan(FIXED))).toEqual(rect(45, 45, 4, 4));
        expect(resizeRect(rect(2, 2, 2, 2), 'bottom-left', -9, 0, PHONE, minimumSpan(PHONE))).toEqual(rect(1, 2, 3, 2));
    });

    it('takes a larger minimum, such as a group with tiles in it', () => {
        expect(resizeRect(rect(1, 1, 10, 10), 'bottom-right', -9, -9, FIXED, { width: 6, height: 4 })).toEqual(rect(1, 1, 6, 4));
    });
});

describe('removeEmptyRows', () => {
    it('takes out rows no tile covers, and keeps gaps beside tiles', () => {
        // Row 3 is empty; in rows 4 and 5 only the left half is used.
        const tiles = [rect(1, 1, 4, 2), rect(1, 4, 2, 2), rect(3, 6, 2, 1), rect(1, 9, 4, 1)];

        expect(removeEmptyRows(tiles)).toEqual([rect(1, 1, 4, 2), rect(1, 3, 2, 2), rect(3, 5, 2, 1), rect(1, 6, 4, 1)]);
    });

    it('moves the first tile up to the first row', () => {
        expect(removeEmptyRows([rect(2, 3, 1, 1)])).toEqual([rect(2, 1, 1, 1)]);
    });
});

describe('makeRoom', () => {
    it('pushes overlapping tiles down, and the tiles they then overlap', () => {
        const before = [rect(1, 1, 4, 2), rect(1, 2, 2, 2), rect(1, 4, 2, 1)];
        const after = makeRoom(before, 0);

        expect(after).toEqual([rect(1, 1, 4, 2), rect(1, 3, 2, 2), rect(1, 5, 2, 1)]);
        expect(noOverlaps(after)).toBe(true);
    });

    it('leaves tiles alone that do not overlap', () => {
        const before = [rect(1, 1, 2, 2), rect(3, 1, 2, 2), rect(1, 5, 4, 1)];

        expect(makeRoom(before, 0)).toEqual(before);
    });
});

// The owner's example of a phone dashboard (plan §5, step 0):
//   AAAB
//   AAAC
//   DDEE
//   DDEE
const A = rect(1, 1, 3, 2);
const B = rect(4, 1, 1, 1);
const C = rect(4, 2, 1, 1);
const D = rect(1, 3, 2, 2);
const E = rect(3, 3, 2, 2);
const PHONE_TILES = [A, B, C, D, E];

describe('resizeOnScrollingGrid', () => {
    it('pushes the tiles below down by as much as the tile grew', () => {
        const after = resizeOnScrollingGrid(PHONE_TILES, 0, rect(1, 1, 3, 3));

        expect(after).toEqual([rect(1, 1, 3, 3), B, C, rect(1, 4, 2, 2), rect(3, 4, 2, 2)]);
        expect(noOverlaps(after)).toBe(true);
    });

    it('lets them back up when it shrinks, without a gap', () => {
        const grown = resizeOnScrollingGrid(PHONE_TILES, 0, rect(1, 1, 3, 3));

        expect(resizeOnScrollingGrid(grown, 0, rect(1, 1, 3, 2))).toEqual(PHONE_TILES);
    });

    it('moves tiles up only as far as the tiles beside them allow', () => {
        // A shrinks to one row; D and E are below A and C, and C still ends at row 2.
        const after = resizeOnScrollingGrid(PHONE_TILES, 0, rect(1, 1, 3, 1));

        expect(after).toEqual([rect(1, 1, 3, 1), B, C, D, E]);
    });

    it('closes whole empty rows (the owner, 2026-10-16)', () => {
        const tiles = [rect(1, 1, 2, 2), rect(1, 5, 2, 2)];

        expect(resizeOnScrollingGrid(tiles, 0, rect(1, 1, 2, 3))).toEqual([rect(1, 1, 2, 3), rect(1, 4, 2, 2)]);
    });

    it('pushes down what a wider tile now covers', () => {
        const after = resizeOnScrollingGrid(PHONE_TILES, 3, rect(1, 3, 3, 2));

        expect(after[3]).toEqual(rect(1, 3, 3, 2));
        expect(after[4]).toEqual(rect(3, 5, 2, 2));
        expect(noOverlaps(after)).toBe(true);
    });
});

describe('lowestResizedRow', () => {
    it('is the empty rows below the lowest tile', () => {
        expect(lowestResizedRow(PHONE_TILES, 3)).toBe(7);
    });

    it('leaves the lowest tile room to grow (issue #39)', () => {
        // Before #39 the lowest tile was limited to the empty rows below the other tiles: row 5 here.
        const tiles = [rect(1, 1, 4, 2), rect(1, 3, 4, 2)];

        expect(lowestResizedRow(tiles, 3)).toBe(7);
    });
});

describe('moveOnScrollingGrid', () => {
    it('closes the place the tile left and makes room where it goes', () => {
        // D moves to the bottom, below E: E stays, D's place stays empty only beside E.
        const after = moveOnScrollingGrid(PHONE_TILES, 3, rect(1, 5, 2, 2));

        expect(after).toEqual([A, B, C, rect(1, 5, 2, 2), E]);
        expect(noOverlaps(after)).toBe(true);
    });

    it('swaps a tile with the one below it when dragged a row down', () => {
        const tiles = [rect(1, 1, 4, 1), rect(1, 2, 4, 1)];

        expect(moveOnScrollingGrid(tiles, 0, rect(1, 2, 4, 1))).toEqual([rect(1, 2, 4, 1), rect(1, 1, 4, 1)]);
    });

    it('goes no lower than just below the lowest other tile', () => {
        // A, moved far down: D and E cannot move up (C still holds column 4 down to row 2), and A
        // comes right below them.
        const after = moveOnScrollingGrid(PHONE_TILES, 0, rect(1, 40, 3, 2));

        expect(after).toEqual([rect(1, 5, 3, 2), B, C, D, E]);

        // A full-width tile above full-width tiles: they close up, and it comes right below them.
        const rows = [rect(1, 1, 4, 2), rect(1, 3, 4, 1), rect(1, 4, 4, 1)];

        expect(moveOnScrollingGrid(rows, 0, rect(1, 30, 4, 2))).toEqual([rect(1, 3, 4, 2), rect(1, 1, 4, 1), rect(1, 2, 4, 1)]);
        expect(noOverlaps(after)).toBe(true);
    });

    it('gives the layout it started from when moved back', () => {
        expect(moveOnScrollingGrid(PHONE_TILES, 0, A)).toEqual(PHONE_TILES);
    });

    it('never leaves tiles overlapping', () => {
        for (let x = 1; x <= 4; x++) {
            for (let y = 1; y <= 6; y++) {
                const to = moveRect(D, x - D.x, y - D.y, PHONE);

                expect(noOverlaps(moveOnScrollingGrid(PHONE_TILES, 3, to))).toBe(true);
            }
        }
    });
});

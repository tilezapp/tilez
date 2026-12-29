import { describe, expect, it } from 'vitest';
import { catalogEntry, defaultSpan, spanForShape } from '../../src/editing/tile_catalog.ts';

/** Square cells of 100 pixels, 10 apart, as on a scrolling grid. */
const square = (span: { width: number; height: number }) : { width: number; height: number } => ({ width: 110 * span.width - 10, height: 110 * span.height - 10 });

describe('a new tile for a style made for a shape (tile-styles.md TY-10)', () => {
    it('is wide, square or tall on a scrolling grid, at about its type\'s usual area, the larger of two as near', () => {
        const value = defaultSpan(catalogEntry('value'), { columns: 4 });

        expect(value).toEqual({ width: 2, height: 2 });
        expect(spanForShape(value, 2, { columns: 4 }, square)).toEqual({ width: 4, height: 2 });
        expect(spanForShape(value, 1, { columns: 4 }, square)).toEqual({ width: 2, height: 2 });
        expect(spanForShape(value, 0.5, { columns: 4 }, square)).toEqual({ width: 2, height: 4 });
    });

    it('takes the cells\' shape on the screen into account on a fixed grid, and stays within it', () => {
        // A landscape tablet's 48 × 48 grid: cells about 1.6 times as wide as high.
        const flat = (span: { width: number; height: number }) : { width: number; height: number } => ({ width: 33 * span.width, height: 20 * span.height });
        const grid = { columns: 48, rows: 48 };
        const wide = spanForShape(defaultSpan(catalogEntry('value'), grid), 2, grid, flat);
        const size = flat(wide);

        expect(size.width / size.height).toBeCloseTo(2, 0);
        expect(wide.width * wide.height).toBeGreaterThan(40);
        expect(wide.width * wide.height).toBeLessThan(80);
        expect(spanForShape({ width: 4, height: 4 }, 2, { columns: 2, rows: 2 }, square)).toEqual({ width: 2, height: 1 });
    });
});

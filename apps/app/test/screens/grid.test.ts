import { describe, expect, it } from 'vitest';
import { GRID_SPACING, scrollingHeight, tileRect } from '../../src/screens/grid.ts';

// A screen of 4 × 2 cells of 100 × 50, 6 apart, 4 from the edge: 4 + 4·100 + 3·6 + 4 = 426 wide.
const grid = { width: 426, height: 114, columns: 4, rows: 2, margin: 4, spacing: 6 };

describe('tileRect', () => {
    it('places a tile by its 1-based position and span', () => {
        expect(tileRect({ x: 1, y: 1, width: 1, height: 1 }, grid)).toEqual({ left: 4, top: 4, width: 100, height: 50 });
        expect(tileRect({ x: 2, y: 2, width: 2, height: 1 }, grid)).toEqual({ left: 110, top: 60, width: 206, height: 50 });
    });

    it('cuts off a span that runs past the grid, as the legacy grid does', () => {
        expect(tileRect({ x: 4, y: 2, width: 3, height: 5 }, grid)).toEqual({ left: 322, top: 60, width: 100, height: 50 });
    });

    it('matches the legacy screen of 48 x 48 cells', () => {
        const screen = { ...GRID_SPACING, columns: 48, rows: 48, width: 1076.36, height: 760 };
        const video = tileRect({ x: 1, y: 1, width: 32, height: 32 }, screen);
        const solarPanels = tileRect({ x: 1, y: 33, width: 9, height: 17 }, screen);

        expect(video.left).toBe(4);
        // Solar panels starts below the video tile and ends at the bottom margin (row 49 is cut).
        expect(solarPanels.top).toBeCloseTo(video.top + video.height + 6, 6);
        expect(solarPanels.top + solarPanels.height).toBeCloseTo(760 - 4, 6);
    });

    it('has square cells and no bottom edge when it scrolls', () => {
        // A phone 390 wide, 4 columns: (390 - 8 - 18) / 4 = 91 per cell.
        const phone = { ...GRID_SPACING, columns: 4, width: 390, height: 700 };
        const video = tileRect({ x: 1, y: 1, width: 4, height: 3 }, phone);
        const below = tileRect({ x: 1, y: 30, width: 2, height: 2 }, phone);

        expect(video).toEqual({ left: 4, top: 4, width: 382, height: 3 * 91 + 2 * 6 });
        expect(below.top).toBe(4 + 29 * 97);
        expect(below.height).toBe(2 * 91 + 6);
        expect(scrollingHeight([{ x: 1, y: 1, width: 4, height: 3 }, { x: 1, y: 30, width: 2, height: 2 }], phone)).toBe(below.top + below.height + 4);
        expect(scrollingHeight([], phone)).toBe(0);
    });
});

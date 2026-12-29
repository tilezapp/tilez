import { describe, expect, it } from 'vitest';
import { TILE_ACTIONS_HEIGHT, TILE_ACTIONS_WIDTH, tileActionsPlace } from '../../src/editing/tile_actions_place.ts';

const FIXED = { width: 1188, height: 800, columns: 64, rows: 64, margin: 6, spacing: 12 };
const SCROLLING = { width: 402, height: 700, columns: 12, margin: 6, spacing: 10 };

describe('where the selected tile’s toolbar goes', () => {
    it('is above the tile where there is room', () => {
        expect(tileActionsPlace({ left: 100, top: 300, width: 200, height: 100 }, FIXED)).toEqual({ left: 100, top: 300 - 12 - TILE_ACTIONS_HEIGHT });
    });

    it('is above the tile where it just fits', () => {
        expect(tileActionsPlace({ left: 0, top: 12 + TILE_ACTIONS_HEIGHT, width: 200, height: 100 }, FIXED).top).toBe(0);
    });

    it('is below a tile at the top', () => {
        expect(tileActionsPlace({ left: 6, top: 6, width: 200, height: 100 }, FIXED).top).toBe(118);
    });

    it('is inside a tile as high as a fixed grid, below the grips of its corners', () => {
        const { top } = tileActionsPlace({ left: 6, top: 6, width: 1176, height: 788 }, FIXED);

        expect(top).toBe(56);
        expect(top + TILE_ACTIONS_HEIGHT).toBeLessThanOrEqual(FIXED.height);
    });

    it('is below a high tile on a scrolling screen, which has room below its tiles', () => {
        expect(tileActionsPlace({ left: 6, top: 6, width: 390, height: 900 }, SCROLLING).top).toBe(918);
    });

    it('is below a tile whose top is at the edge of what is in view', () => {
        expect(tileActionsPlace({ left: 6, top: 410, width: 200, height: 100 }, SCROLLING, { top: 400, bottom: 1100 }).top).toBe(522);
    });

    it('is above a tile whose end is out of view', () => {
        expect(tileActionsPlace({ left: 6, top: 1000, width: 200, height: 300 }, SCROLLING, { top: 400, bottom: 1100 }).top).toBe(1000 - 12 - TILE_ACTIONS_HEIGHT);
    });

    it('is inside a tile that fills what is in view, and goes on above and below it', () => {
        expect(tileActionsPlace({ left: 6, top: 300, width: 390, height: 900 }, SCROLLING, { top: 400, bottom: 1100 }).top).toBe(450);
    });

    it('stays in view in a tile of which little is', () => {
        const { top } = tileActionsPlace({ left: 6, top: 1050, width: 390, height: 900 }, { ...SCROLLING }, { top: 1000, bottom: 1100 });

        expect(top).toBe(1100 - TILE_ACTIONS_HEIGHT);
    });

    it('is next to a tile that is out of view', () => {
        expect(tileActionsPlace({ left: 6, top: 1200, width: 200, height: 100 }, SCROLLING, { top: 400, bottom: 1100 }).top).toBe(1200 - 12 - TILE_ACTIONS_HEIGHT);
    });

    it('does not go over the right edge, nor over the left one on a narrow screen', () => {
        expect(tileActionsPlace({ left: 1100, top: 300, width: 80, height: 100 }, FIXED).left).toBe(FIXED.width - TILE_ACTIONS_WIDTH);
        expect(tileActionsPlace({ left: 250, top: 300, width: 40, height: 100 }, { ...SCROLLING, width: 300 }).left).toBe(300 - TILE_ACTIONS_WIDTH);
        expect(tileActionsPlace({ left: 100, top: 300, width: 40, height: 100 }, { ...SCROLLING, width: 160 }).left).toBe(0);
    });
});

import { describe, expect, it } from 'vitest';
import { clickedTiles, isSecondClick, type FirstClick } from '../../src/editing/tile_clicks.ts';

describe('what a click selects and a double-click opens', () => {
    it('is the tile on top, where nothing there is selected', () => {
        expect(clickedTiles(['light', 'group'], undefined)).toEqual({ selected: 'light', opened: 'light', goesBelow: false });
        expect(clickedTiles(['light', 'group'], 'elsewhere')).toEqual({ selected: 'light', opened: 'light', goesBelow: false });
    });

    it('selects the tile below the selected one, and opens the selected one', () => {
        expect(clickedTiles(['light', 'group'], 'light')).toEqual({ selected: 'group', opened: 'light', goesBelow: true });
    });

    it('opens a selected group under a tile', () => {
        expect(clickedTiles(['light', 'group'], 'group')).toEqual({ selected: 'light', opened: 'group', goesBelow: true });
    });

    it('keeps the only tile there selected, and opens it', () => {
        expect(clickedTiles(['light'], 'light')).toEqual({ selected: 'light', opened: 'light', goesBelow: false });
    });

    it('is nothing beside every tile', () => {
        expect(clickedTiles([], 'light')).toEqual({ selected: undefined, opened: undefined, goesBelow: false });
    });
});

describe('the second click of a double-click', () => {
    const first: FirstClick = { opened: 'light', isMouse: true, x: 100, y: 200, time: 1_000 };

    it('comes soon, at the same place', () => {
        expect(isSecondClick(first, { x: 102, y: 197, time: 1_300 }, 4)).toBe(true);
    });

    it('is not one that comes later, or elsewhere', () => {
        expect(isSecondClick(first, { x: 100, y: 200, time: 1_500 }, 4)).toBe(false);
        expect(isSecondClick(first, { x: 105, y: 200, time: 1_300 }, 4)).toBe(false);
        expect(isSecondClick(first, { x: 100, y: 190, time: 1_300 }, 4)).toBe(false);
    });
});

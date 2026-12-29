import type { GridGeometry, TileRect } from '../screens/grid.ts';

// Where the selected tile's toolbar goes (dashboard-editor L-11).

/** The toolbar's height. */
export const TILE_ACTIONS_HEIGHT = 48;
/**
 * Its width: Edit, Duplicate and ⋯, then Delete after its line (`tile_actions.tsx`, editor-usability.md
 * EU-26). Chrome draws it at 185 pixels, WebKit 2 wider (the Mac's tile-toolbar results, note 1): it is
 * placed by a little more, so that it stays inside the screens in both.
 */
export const TILE_ACTIONS_WIDTH = 192;
/** Between the tile and the toolbar. */
const GAP = 12;
/** Inside a tile, the toolbar is this far below its top: clear of the corners' grips, by touch too. */
const BELOW_THE_GRIPS = 50;

/** The part of the screen that is in view, down the layer the tiles are in. */
export interface VisiblePart {
    readonly top: number;
    readonly bottom: number;
}

/** Everything below the screen's top: a scrolling screen where nothing is known of its scrolling. */
const ALL_OF_IT: VisiblePart = { top: 0, bottom: Infinity };

/**
 * Above the tile, else below it, whichever is in view; where neither is, inside the tile, so that the
 * toolbar is never off the screen. A fixed grid is in view as a whole. For a tile that is out of view
 * itself, as if all of the screen were in view.
 */
export function tileActionsPlace(tile: TileRect, grid: GridGeometry, view?: VisiblePart) : { left: number; top: number } {
    const left = Math.max(0, Math.min(tile.left, grid.width - TILE_ACTIONS_WIDTH));
    const above = tile.top - GAP - TILE_ACTIONS_HEIGHT;
    const tileBottom = tile.top + tile.height;
    const below = tileBottom + GAP;
    const known = grid.rows === undefined ? (view ?? ALL_OF_IT) : { top: 0, bottom: grid.height };
    const isTileInView = tileBottom > known.top && tile.top < known.bottom;
    const { top, bottom } = isTileInView ? known : ALL_OF_IT;

    if (above >= top) {
        return { left, top: above };
    }
    if (below + TILE_ACTIONS_HEIGHT <= bottom) {
        return { left, top: below };
    }

    return { left, top: Math.min(Math.max(tile.top, top) + BELOW_THE_GRIPS, bottom - TILE_ACTIONS_HEIGHT) };
}

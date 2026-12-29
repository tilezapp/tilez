// What a click in edit mode selects, and what a double-click of the mouse opens (dashboard-editor L-2, L-15).

/** A click soon after another one, at the same place, is the second of a double-click: Windows's default. */
const DOUBLE_CLICK_MS = 500;
/**
 * How long a mouse click on the selected tile waits for a second one before it selects the tile below:
 * a double-click must not select that one first (the owner, 2026-12-01). Shorter than a double-click may
 * take, as most are much faster and the wait is felt.
 */
export const SELECT_BELOW_DELAY_MS = 400;

export interface ClickedTiles {
    /** What the click selects; nothing beside every tile. */
    readonly selected: string | undefined;
    /** What is opened if the click turns out to be the first of a double-click. */
    readonly opened: string | undefined;
    /** Whether the click takes the selection from a tile to the one below it. */
    readonly goesBelow: boolean;
}

/**
 * A click where the tiles `under` lie, top first. It selects the one on top, or, where the selected
 * tile lies, the next one below it (so a group under tiles is reached). A double-click opens the tile
 * it was made on: the selected one, where a single click selects the one below.
 */
export function clickedTiles(under: readonly string[], selectedId: string | undefined) : ClickedTiles {
    const at = selectedId === undefined ? -1 : under.indexOf(selectedId);

    return {
        selected: under[(at + 1) % under.length],
        opened: at >= 0 ? selectedId : under[0],
        goesBelow: at >= 0 && under.length > 1,
    };
}

/** A click on the tiles, kept for a second one at the same place. */
export interface FirstClick {
    readonly opened: string;
    readonly isMouse: boolean;
    readonly x: number;
    readonly y: number;
    readonly time: number;
}

/** Whether a click is the second of a double-click; `slack` is how far the pointer may have moved. */
export function isSecondClick(first: FirstClick, second: { x: number; y: number; time: number }, slack: number) : boolean {
    return second.time - first.time < DOUBLE_CLICK_MS && Math.abs(second.x - first.x) <= slack && Math.abs(second.y - first.y) <= slack;
}

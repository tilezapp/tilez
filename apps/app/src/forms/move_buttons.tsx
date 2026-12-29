import { useEffect, useRef, useState, type ReactNode } from 'react';
import { HStack, IconButton } from '@chakra-ui/react';
import { IconGlyph } from '../ui/icon_glyph.tsx';

// Moving an item of a list up or down, from the list itself (reordering.md RO-1): an up and a down
// arrow at the end of each row, the first's up and the last's down disabled. After a move the focus
// follows the item, so that pressing again moves it further (RO-3).

export type MoveBy = -1 | 1;

/** Where an item went, so that its arrows take the focus there. */
export interface MovedItem {
    readonly index: number;
    readonly by: MoveBy;
}

/** A list's last move: `moved` for its rows, `track` to record one. */
export function useMovedItem() : { moved: MovedItem | undefined; track: (index: number, by: MoveBy) => void; done: () => void } {
    const [moved, setMoved] = useState<MovedItem>();

    return {
        moved,
        track: (index, by) => setMoved({ index: index + by, by }),
        done: () => setMoved(undefined),
    };
}

/** `items` with the one at `index` moved by one place. */
export function movedBy<T>(items: readonly T[], index: number, by: MoveBy) : T[] {
    const to = index + by;

    if (to < 0 || to >= items.length) {
        return [...items];
    }

    const moved = [...items];
    const [taken] = moved.splice(index, 1);
    moved.splice(to, 0, taken!);

    return moved;
}

interface MoveButtonsProps {
    /** The item, for the buttons' labels: "Move Rule 2 up". */
    readonly label: string;
    readonly index: number;
    readonly count: number;
    readonly onMove: (by: MoveBy) => void;
    /** Set when this item was just moved: the arrow it was moved with takes the focus (or the other, at an end). */
    readonly focus?: MoveBy | undefined;
    readonly onFocused?: (() => void) | undefined;
}

export function MoveButtons({ label, index, count, onMove, focus, onFocused }: MoveButtonsProps) : ReactNode {
    const upButton = useRef<HTMLButtonElement>(null);
    const downButton = useRef<HTMLButtonElement>(null);
    const isFirst = index === 0;
    const isLast = index === count - 1;

    useEffect(() => {
        if (focus === undefined) {
            return;
        }

        const goesUp = focus === -1 ? !isFirst : isLast;
        (goesUp ? upButton : downButton).current?.focus();
        onFocused?.();
    }, [focus, isFirst, isLast, onFocused]);

    // One item has nowhere to go.
    if (count < 2) {
        return null;
    }

    return (
        <HStack gap="0.5" flex="none">
            <IconButton ref={upButton} aria-label={`Move ${label} up`} title="Move up" size="sm" variant="ghost" disabled={isFirst} onClick={() => onMove(-1)}>
                <IconGlyph name="arrow-up" size={16} color={isFirst ? '#52525b' : '#d4d4d8'} />
            </IconButton>
            <IconButton ref={downButton} aria-label={`Move ${label} down`} title="Move down" size="sm" variant="ghost" disabled={isLast} onClick={() => onMove(1)}>
                <IconGlyph name="arrow-down" size={16} color={isLast ? '#52525b' : '#d4d4d8'} />
            </IconButton>
        </HStack>
    );
}

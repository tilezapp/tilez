import { createContext, useContext, useEffect, useRef, type DOMAttributes, type RefObject } from 'react';

// What pressing the tile does, where its view decides it (a light or a switch: a tap switches it, a
// hold opens a light's card): the whole tile takes it, its title and padding too, not only the
// content (the owner, 2026-11-10: for a light or a switch, the whole tile by default). The view
// gives its handlers; the frame puts them on the tile's box. What has a tap
// of its own inside the tile (a light's level chip, the warning mark) stops it from reaching there.

/** The handlers of a press on the tile. */
export type TilePress = Pick<DOMAttributes<HTMLDivElement>, 'onClick' | 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onPointerLeave' | 'onContextMenu'>;

/** Gives the frame the view's press handlers, by a ref that always holds the latest; undefined: none. */
export const TilePressContext = createContext<(press: RefObject<TilePress> | undefined) => void>(() => {});

/** The tile's view makes `press` what pressing the whole tile does, for as long as it is shown. */
export function useTilePress(press: TilePress) : void {
    const latest = useRef(press);
    latest.current = press;
    const give = useContext(TilePressContext);

    useEffect(() => {
        give(latest);

        return () => give(undefined);
    }, [give]);
}

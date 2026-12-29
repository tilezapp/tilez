import type { ReactNode } from 'react';
import { contentAnchor, type ContentPosition } from '@tilez/model';

/**
 * A tile's content in the room its size gives it (tile-layout.md TL-4): that share of the content
 * area across and down, at the content's position (TL-2), the content filling it as it filled the
 * whole area. Without a size, the content as it is. A light and a switch put their icon (and a
 * light its chip) in it; a value tile sizes only its number or gauge, so that its sparkline and
 * caption keep the tile's width (the owner, 2026-11-10).
 */
export function ContentRoom({ size, position, children }: { size: number | undefined; position: ContentPosition | undefined; children: ReactNode }) : ReactNode {
    if (size === undefined) {
        return children;
    }

    const { horizontal, vertical } = contentAnchor(position ?? 'middle-center');
    const offset = (side: 'start' | 'middle' | 'end') : string => `${side === 'start' ? 0 : side === 'middle' ? (100 - size) / 2 : 100 - size}%`;

    return (
        <div
            style={{
                position: 'absolute',
                width: `${size}%`,
                height: `${size}%`,
                left: offset(horizontal === 'left' ? 'start' : horizontal === 'center' ? 'middle' : 'end'),
                top: offset(vertical === 'top' ? 'start' : vertical === 'middle' ? 'middle' : 'end'),
            }}
        >
            {children}
        </div>
    );
}

import { contentAnchor, type ContentPosition } from '@tilez/model';
import type { Constraints } from '@tilez/layout';
import type { HorizontalAlignment, VerticalAlignment } from './flex_label.ts';

// Where a tile's content goes in its room (tile-layout.md TL-2, TL-3): a box of the content's usual
// size, anchored at the position, and what is drawn in it lined up the same way. It anchors; it does
// not shrink. No position: centered, as the tiles were drawn before (TL-6).

/** The box of a content `w` by `h` (constraint expressions), anchored at `position`, and how to line up what is drawn in it. */
export function anchoredBox(position: ContentPosition | undefined, w: string, h: string) : { constraints: Constraints; align: HorizontalAlignment; valign: VerticalAlignment } {
    if (position === undefined) {
        return { constraints: { center: 'parent.center', w, h }, align: 'center', valign: 'center' };
    }

    const { horizontal, vertical } = contentAnchor(position);
    const across: Constraints = horizontal === 'left' ? { left: 'parent.left' } : horizontal === 'right' ? { right: 'parent.right' } : { centerX: 'parent.center.X' };
    const down: Constraints = vertical === 'top' ? { top: 'parent.top' } : vertical === 'bottom' ? { bottom: 'parent.bottom' } : { centerY: 'parent.center.Y' };

    return { constraints: { ...across, ...down, w, h }, align: horizontal, valign: vertical === 'middle' ? 'center' : vertical };
}

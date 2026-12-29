import { describe, expect, it } from 'vitest';
import { anchoredBox } from '../../src/elements/content_place.ts';

// A tile's content at its position (tile-layout.md TL-2, TL-3, TL-6).

describe("the content's box at its position", () => {
    it('is centered without a position, as before', () => {
        expect(anchoredBox(undefined, 'parent.width*0.8', 'parent.height*0.8')).toEqual({ constraints: { center: 'parent.center', w: 'parent.width*0.8', h: 'parent.height*0.8' }, align: 'center', valign: 'center' });
    });

    it('is anchored at the position, at its usual size, and lines up what is drawn in it the same way', () => {
        expect(anchoredBox('top-left', 'a', 'b')).toEqual({ constraints: { left: 'parent.left', top: 'parent.top', w: 'a', h: 'b' }, align: 'left', valign: 'top' });
        expect(anchoredBox('bottom-right', 'a', 'b')).toEqual({ constraints: { right: 'parent.right', bottom: 'parent.bottom', w: 'a', h: 'b' }, align: 'right', valign: 'bottom' });
        expect(anchoredBox('middle-center', 'a', 'b')).toEqual({ constraints: { centerX: 'parent.center.X', centerY: 'parent.center.Y', w: 'a', h: 'b' }, align: 'center', valign: 'center' });
    });
});

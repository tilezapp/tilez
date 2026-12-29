import { describe, expect, it } from 'vitest';
import { layoutText, type TextStyle } from '../../src/elements/flex_label.ts';

/** Ink below the baseline, in em, of the characters that do not end at it. */
const DESCENTS: Record<string, number> = { ',': 0.15, g: 0.2, '°': -0.1, "'": -0.5 };

/**
 * A stand-in for a 2D context: every character is 0.5 em wide with an ink of 0.7 em above the
 * baseline, ending at the baseline but for `DESCENTS`, and the font reports a descent of 0.3 em.
 * Values are what a real context would give at the 1000 px reference size, rounded to whole
 * pixels as engines do.
 */
function fakeContext() : CanvasRenderingContext2D {
    let size = 0;
    const context = {
        fontKerning: 'auto',
        set font(value: string) {
            size = Number(/(\d+(?:\.\d+)?)px/.exec(value)?.[1] ?? 0);
        },
        get font() : string {
            return `${size}px test`;
        },
        measureText(text: string) {
            return {
                actualBoundingBoxLeft: 0,
                actualBoundingBoxRight: Math.round(text.length * 0.5 * size),
                actualBoundingBoxAscent: Math.round(0.7 * size),
                actualBoundingBoxDescent: Math.round(Math.max(...[...text].map((character) => DESCENTS[character] ?? 0)) * size),
                fontBoundingBoxDescent: Math.round(0.3 * size),
            };
        },
    };

    return context as unknown as CanvasRenderingContext2D;
}

const style: TextStyle = { family: 'test', metrics: { capHeight: 0.692, descent: 0.388 } };

describe('layoutText', () => {
    it('sizes the text so that cap height and descent fill the height', () => {
        const layout = layoutText(fakeContext(), 'AB', 1000, 20, style);

        // 20 / (0.692 + 0.388) = 18.52 px
        expect(layout.font).toBe('400 18.51851851851852px test');
        expect(layout.bounds.height).toBeCloseTo(20, 6);
        // The baseline sits at the cap height, rounded up: ceil(12.81) = 13, centered vertically.
        expect(layout.baseline).toBeCloseTo(13, 6);
    });

    it('takes the font metrics from the style, not from the engine', () => {
        const fromEngine = layoutText(fakeContext(), 'AB', 1000, 20, { family: 'test' });

        // The engine reports 0.7 + 0.3 = 1.0 em: 20 px.
        expect(fromEngine.font).toBe('400 20px test');
    });

    it('shrinks a text that is too wide, unless fitWidth asks for a squeeze instead', () => {
        const shrunk = layoutText(fakeContext(), 'ABCDEFGHIJ', 50, 20, style);
        expect(shrunk.font).toBe('400 10px test'); // 10 characters × 0.5 em = 50 px
        expect(shrunk.scaleX).toBe(1);

        const squeezed = layoutText(fakeContext(), 'ABCDEFGHIJ', 50, 20, { ...style, fitWidth: true });
        expect(squeezed.font).toBe('400 18.51851851851852px test');
        expect(squeezed.scaleX).toBeCloseTo(50 / 92.59, 3);
        // Its bounds squeezed too: the box's width, not the text's.
        expect(squeezed.bounds.left).toBeCloseTo(0, 6);
        expect(squeezed.bounds.width).toBeCloseTo(50, 6);
    });

    it('squeezes a text around the point it is aligned to, so that it still starts or ends at its edge (TS-14, TS-15)', () => {
        for (const align of ['left', 'center', 'right'] as const) {
            const squeezed = layoutText(fakeContext(), 'ABCDEFGHIJ', 50, 20, { ...style, fitWidth: true, align });

            expect(squeezed.squeezeX).toBe({ left: 0, center: 25, right: 50 }[align]);
            expect(squeezed.bounds.left).toBeCloseTo(0, 6);
            expect(squeezed.bounds.width).toBeCloseTo(50, 6);
        }
    });

    it('with fitWidth, squeezes no further than minScaleX, and makes the text smaller beyond it', () => {
        const limited = layoutText(fakeContext(), 'ABCDEFGHIJ', 50, 20, { ...style, fitWidth: true, minScaleX: 0.8 });

        // 50 / (10 × 0.5 em × 0.8) = 12.5 px, squeezed to 0.8.
        expect(limited.font).toBe('400 12.5px test');
        expect(limited.scaleX).toBeCloseTo(0.8, 2);
        expect(limited.bounds.width).toBeCloseTo(50, 6);
    });

    it('with fill, gives a text with descenders the size of one without, hanging them below the box', () => {
        const fill = { ...style, fill: true, valign: 'bottom' as const };
        const plain = layoutText(fakeContext(), '21', 1000, 20, fill);
        const comma = layoutText(fakeContext(), '21,5', 1000, 20, fill);
        const descender = layoutText(fakeContext(), 'g', 1000, 20, fill);

        // 20 / 0.7 = 28.57 px for all three, the baseline at the bottom of the box.
        for (const layout of [plain, comma, descender]) {
            expect(layout.font).toBe('400 28.571428571428573px test');
            expect(layout.baseline).toBeCloseTo(20, 6);
        }
    });

    it('with fill, fits the ink of a text drawn wholly above the baseline', () => {
        const degree = layoutText(fakeContext(), '°', 1000, 20, { ...style, fill: true, valign: 'top' });

        // Its ink is 0.7 − 0.1 = 0.6 em: 33.33 px, the top of the ink at the top of the box.
        expect(degree.font).toBe('400 33.333333333333336px test');
        expect(degree.baseline).toBeCloseTo(0.7 * 33.333333333333336, 6);
    });

    it('with fill, makes a text of little ink no larger than twice its box, unless maxSize allows more', () => {
        const capped = layoutText(fakeContext(), "'", 1000, 20, { ...style, fill: true });
        const filled = layoutText(fakeContext(), "'", 1000, 20, { ...style, fill: true, maxSize: 5 });

        // Its ink is 0.7 − 0.5 = 0.2 em: filling 20 px takes 100 px, twice the box 40.
        expect(capped.font).toBe('400 40px test');
        expect(filled.font).toBe('400 100px test');
    });

    it('aligns the text in the box', () => {
        const right = layoutText(fakeContext(), 'AB', 100, 20, { ...style, align: 'right', valign: 'bottom' });

        expect(right.bounds.left + right.bounds.width).toBeCloseTo(100, 6);
        expect(right.bounds.top + right.bounds.height).toBeCloseTo(20, 6);
    });
});

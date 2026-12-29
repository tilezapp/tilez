import { describe, expect, it } from 'vitest';
import { cssColor, withOpacity } from '../../src/elements/color.ts';

// Colors as a dashboard writes them, `#aarrggbb` with the opacity first, painted with CSS and the canvas.

describe('color', () => {
    it("takes its own opacity times the one asked for: a sparkline's fill (SP-10), a graph's", () => {
        expect(withOpacity('#1e90ff', 0.5)).toBe('rgba(30, 144, 255, 0.5)');
        expect(withOpacity('#fff', 0)).toBe('rgba(255, 255, 255, 0)');
        expect(withOpacity('#801e90ff', 0.5)).toBe('rgba(30, 144, 255, 0.251)');
        expect(withOpacity('not a color', 0.5)).toBe('not a color');
    });

    it('is read as CSS with its opacity first, and left as it is without one (issue #35)', () => {
        expect(cssColor('#80ff0000')).toBe('rgba(255, 0, 0, 0.502)');
        expect(cssColor('#ff0000')).toBe('#ff0000');
        expect(cssColor('#f00')).toBe('#f00');
    });
});

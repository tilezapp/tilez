import { describe, expect, it } from 'vitest';
import { intoRange, rangeEnds } from '../../src/forms/form_rows.tsx';

// A number field's range (issue #44): brought into it, not refused (the owner).

describe('a number brought into its range (#44)', () => {
    it('takes the nearest end of a range with bounds', () => {
        expect(intoRange(-5, { min: 25, max: 400 })).toBe(25);
        expect(intoRange(900, { min: 25, max: 400 })).toBe(400);
        expect(intoRange(120, { min: 25, max: 400 })).toBe(120);
    });

    it('passes a bound it excludes by one: a positive line width of -1 or 0 becomes 1', () => {
        expect(intoRange(-1, { above: 0 })).toBe(1);
        expect(intoRange(0, { above: 0 })).toBe(1);
        expect(intoRange(0.5, { above: 0 })).toBe(0.5);
        expect(rangeEnds({ above: 0 })).toEqual({ lowest: 1 });
    });

    it('rounds where only whole numbers go, and leaves a number without a range as it is', () => {
        expect(intoRange(3.6, { min: 3, max: 7, isInteger: true })).toBe(4);
        expect(intoRange(-42.5, {})).toBe(-42.5);
    });
});

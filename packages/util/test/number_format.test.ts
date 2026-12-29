import { describe, expect, it } from 'vitest';
import { formatDecimals, formatPlainNumber } from '../src/number_format.ts';

describe('number format', () => {
    it('formats numbers as decimal.ToString() does', () => {
        expect(formatPlainNumber(399.512345, 'nl-BE')).toBe('399,512345');
        expect(formatPlainNumber(912, 'en-US')).toBe('912');
    });

    it('tells how many decimals a format shows at most', () => {
        expect(['0', '#,##0', '0.#', '0.00', '0.0#', '0.0000'].map(formatDecimals)).toEqual([0, 0, 1, 2, 2, 4]);
    });
});

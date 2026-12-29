import { describe, expect, it } from 'vitest';
import { lastNumber, lastValue, readingPoints } from '../../src/values/readings.ts';

describe('readings', () => {
    it('are points to draw where they have a time and a number, also one written as a text', () => {
        const readings = [{ time: 1, value: 20 }, { time: 2, value: '21.5' }, { time: 3, value: 'washing' }, { time: 4, value: true }, { time: 5, value: '' }, { time: 6, value: Number.NaN }, { value: 22 }];
        expect(readingPoints(readings)).toEqual([{ time: 1, value: 20 }, { time: 2, value: 21.5 }]);
        expect(readingPoints(null)).toEqual([]);
    });

    it('give the last one, as a number or as it is', () => {
        const readings = [{ time: 1, value: 20 }, { time: 2, value: 'washing' }];
        expect(lastValue(readings)).toBe('washing');
        expect(lastNumber(readings)).toBeNull();
        expect(lastNumber([{ time: 1, value: '7' }])).toBe(7);
        expect(lastValue([])).toBeNull();
    });
});

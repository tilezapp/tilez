import { describe, expect, it } from 'vitest';
import { sparklinePath } from '../../src/elements/sparkline.ts';

// A value tile's sparkline (tiles spec §3, SP-3).

const box = { left: 0, top: 0, width: 100, height: 20 };

describe('sparkline', () => {
    it('is scaled to its own lowest and highest readings, not held at 0, across the box by time', () => {
        const path = sparklinePath([{ time: 0, value: 20 }, { time: 50, value: 25 }, { time: 100, value: 22 }], box, 2);

        expect(path).toEqual([{ x: 0, y: 18 }, { x: 50, y: 2 }, { x: 100, y: 11.6 }]);
    });

    it('scales negative readings the same way', () => {
        expect(sparklinePath([{ time: 0, value: -10 }, { time: 10, value: -5 }], box, 0)).toEqual([{ x: 0, y: 20 }, { x: 100, y: 0 }]);
    });

    it('draws readings that are all the same as a flat line across the middle', () => {
        expect(sparklinePath([{ time: 0, value: 7 }, { time: 10, value: 7 }], box, 2).map(({ y }) => y)).toEqual([10, 10]);
    });

    it('draws nothing for fewer than two readings, or no time between them', () => {
        expect(sparklinePath([{ time: 0, value: 7 }], box, 2)).toEqual([]);
        expect(sparklinePath([{ time: 5, value: 7 }, { time: 5, value: 8 }], box, 2)).toEqual([]);
    });
});

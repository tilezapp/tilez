import { describe, expect, it } from 'vitest';
import { cumulativePoints } from '../../src/elements/graph.ts';

describe('graph (graph points)', () => {
    it('sums a cumulative series', () => {
        expect(cumulativePoints([{ time: 1, value: 2 }, { time: 2, value: 3 }, { time: 3, value: -1 }]).map((point) => point.value)).toEqual([2, 5, 4]);
    });
});

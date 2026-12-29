import { describe, expect, it } from 'vitest';
import { deepEqual } from '../src/deep_equal.ts';

describe('deepEqual', () => {
    it('compares primitives as they are', () => {
        expect(deepEqual(1, 1)).toBe(true);
        expect(deepEqual('a', 'a')).toBe(true);
        expect(deepEqual(Number.NaN, Number.NaN)).toBe(true);
        expect(deepEqual(1, '1')).toBe(false);
        expect(deepEqual(null, undefined)).toBe(false);
        expect(deepEqual(null, {})).toBe(false);
    });

    it('compares objects by their values, in any key order', () => {
        expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
        expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
        expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    });

    it('takes a key set to undefined as left out', () => {
        expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    });

    it('compares arrays item by item, in order', () => {
        expect(deepEqual([1, [2, 3]], [1, [2, 3]])).toBe(true);
        expect(deepEqual([1, 2], [2, 1])).toBe(false);
        expect(deepEqual([1], [1, 1])).toBe(false);
        expect(deepEqual([], {})).toBe(false);
    });
});

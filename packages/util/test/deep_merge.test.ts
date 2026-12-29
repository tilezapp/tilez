import { describe, expect, it } from 'vitest';
import { deepMerge, isPlainObject } from '../src/deep_merge.ts';

describe('deep merge', () => {
    it('lays one object over another at every depth', () => {
        const base = { a: 1, scales: { y: { min: 0, ticks: { color: 'gray', font: { size: 11 } } } } };
        const over = { b: 2, scales: { y: { grace: '10%', ticks: { color: 'red' } } } };

        expect(deepMerge(base, over)).toEqual({ a: 1, b: 2, scales: { y: { min: 0, grace: '10%', ticks: { color: 'red', font: { size: 11 } } } } });
        // Neither is changed.
        expect(base.scales.y.ticks.color).toBe('gray');
        expect(over).toEqual({ b: 2, scales: { y: { grace: '10%', ticks: { color: 'red' } } } });
    });

    it('replaces lists, values and null, and keeps what it leaves out', () => {
        expect(deepMerge({ dash: [1, 1], width: 2 }, { dash: [4] })).toEqual({ dash: [4], width: 2 });
        expect(deepMerge({ legend: { display: true } }, { legend: null })).toEqual({ legend: null });
        expect(deepMerge({ legend: { display: true } }, { legend: false })).toEqual({ legend: false });
        expect(deepMerge({ a: 1 }, undefined)).toEqual({ a: 1 });
        expect(deepMerge({ a: 1 }, {})).toEqual({ a: 1 });
        expect(deepMerge(undefined, { a: { b: 1 } })).toEqual({ a: { b: 1 } });
    });

    it('keeps functions of the base where the object over it leaves them', () => {
        const callback = (value: number) : string => `${value} W`;
        const merged = deepMerge({ ticks: { callback, color: 'gray' } }, { ticks: { color: 'red' } });

        expect(merged.ticks.callback).toBe(callback);
        expect(merged.ticks.color).toBe('red');
    });

    it('never reaches a prototype', () => {
        const over = JSON.parse('{ "__proto__": { "polluted": true }, "a": { "constructor": { "prototype": { "polluted": true } } } }') as unknown;
        const merged = deepMerge<Record<string, unknown>>({}, over);

        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(merged.polluted).toBeUndefined();
        expect(merged.a).toEqual({});
    });

    it('knows plain objects', () => {
        expect(isPlainObject({})).toBe(true);
        expect(isPlainObject(Object.create(null))).toBe(true);
        expect(isPlainObject([])).toBe(false);
        expect(isPlainObject(null)).toBe(false);
        expect(isPlainObject(new Date())).toBe(false);
        expect(isPlainObject(() => 1)).toBe(false);
    });
});

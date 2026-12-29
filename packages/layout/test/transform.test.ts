import { describe, expect, it } from 'vitest';
import { transformValue } from '../src/transform.ts';

describe('transformValue', () => {
    it('applies an arithmetic expression to the value', () => {
        expect(transformValue(1500, 'value/1000')).toBe(1.5);
        expect(transformValue(21.456, 'round(value*10)/10')).toBe(21.5);
        expect(transformValue(3, '-Value + 10')).toBe(7);
    });

    it('leaves the value alone without a transform, and keeps no data as no data', () => {
        expect(transformValue(42, undefined)).toBe(42);
        expect(transformValue(null, 'value*2')).toBeNull();
    });

    it('gives no data for an expression that gives no finite number', () => {
        expect(transformValue(5, 'value/0')).toBeNull();
        expect(transformValue(5, 'other*2')).toBeNull();
        expect(transformValue(5, 'value *')).toBeNull();
    });
});

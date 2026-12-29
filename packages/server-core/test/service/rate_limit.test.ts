import { describe, expect, it } from 'vitest';
import { createRateLimit } from '../../src/service/rate_limit.ts';

describe('rate limit', () => {
    it('allows a number of attempts per key and window', () => {
        const limit = createRateLimit(2, 1000);

        expect([limit.take('a', 0), limit.take('a', 10), limit.take('a', 20)]).toEqual([true, true, false]);
        expect(limit.take('b', 20)).toBe(true);
        expect(limit.take('a', 1000)).toBe(true);
    });
});

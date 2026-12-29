import { describe, expect, it } from 'vitest';
import { askAgainAt } from '../src/mdns.ts';

describe('a browse asks again (RFC 6762 §5.2)', () => {
    it('after a second, then with the gap doubling, while time is left', () => {
        expect(askAgainAt(8_000)).toEqual([1_000, 3_000, 7_000]);
        expect(askAgainAt(3_000)).toEqual([1_000]);
        expect(askAgainAt(20_000)).toEqual([1_000, 3_000, 7_000, 15_000]);
    });

    it('after half the time, for a browse shorter than two seconds', () => {
        expect(askAgainAt(1_000)).toEqual([500]);
    });
});

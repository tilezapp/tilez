import { describe, expect, it } from 'vitest';
import { countTap, NO_TAPS, SECRET_TAPS, TAP_GAP_MS, type TapCount } from '../../src/settings/secret_taps.ts';

// The hidden switch for Diagnostics (docs/specs/settings.md DI-4).

const tapAt = (times: readonly number[]) : TapCount => times.reduce(countTap, NO_TAPS);

describe('secret taps', () => {
    it('reach the count on the 9th quick tap', () => {
        const times = Array.from({ length: SECRET_TAPS }, (_, index) => 1000 + index * 300);

        expect(tapAt(times.slice(0, -1)).count).toBe(SECRET_TAPS - 1);
        expect(tapAt(times).count).toBe(SECRET_TAPS);
    });

    it('start again after a pause', () => {
        expect(tapAt([1000, 1300, 1600, 1600 + TAP_GAP_MS + 1]).count).toBe(1);
    });

    it('start again after the switch flipped, so 9 more taps flip it back', () => {
        const times = Array.from({ length: SECRET_TAPS + 1 }, (_, index) => 1000 + index * 300);

        expect(tapAt(times).count).toBe(1);
    });
});

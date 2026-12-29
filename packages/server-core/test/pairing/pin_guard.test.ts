import { describe, expect, it } from 'vitest';
import { createPinGuard } from '../../src/pairing/pin_guard.ts';

// The PIN's guard (hub-pairing.md HP-9), shared by pairing and a display's joining (displays.md DY-12).

describe('the PIN\'s guard', () => {
    it('reads a PIN as a code is typed', () => {
        const pins = createPinGuard();

        expect(pins.matches('48 29-13', '482913')).toBe(true);
        expect(pins.matches('482914', '482913')).toBe(false);
        expect(pins.matches('4829', '482913')).toBe(false);
    });

    it('blocks an address after ten wrong PINs in an hour, for an hour, and counts the last day\'s', () => {
        const pins = createPinGuard();
        const start = 1_000_000;

        for (let wrong = 0; wrong < 10; wrong++) {
            pins.noteWrong('192.168.1.20', start + wrong);
        }

        expect(pins.isBlocked('192.168.1.20', start + 10)).toBe(true);
        expect(pins.isBlocked('192.168.1.21', start + 10)).toBe(false);
        expect(pins.isBlocked('192.168.1.20', start + 60 * 60_000 + 10)).toBe(false);
        expect(pins.wrongInLastDay(start + 60 * 60_000 + 10)).toBe(10);
        expect(pins.wrongInLastDay(start + 24 * 60 * 60_000 + 10)).toBe(0);
    });
});

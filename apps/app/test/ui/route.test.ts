import { describe, expect, it } from 'vitest';
import { isDisplayAddress } from '../../src/ui/route.ts';

// A display's page (docs/specs/displays.md DY-22): a Tilez Hub opens the dashboard with `?display`.

describe('a display\'s address', () => {
    it('has display in its query, with a value or without', () => {
        expect(isDisplayAddress('?display')).toBe(true);
        expect(isDisplayAddress('?display=1')).toBe(true);
        expect(isDisplayAddress('?code=abc&display')).toBe(true);
    });

    it('is no other address', () => {
        expect(isDisplayAddress('')).toBe(false);
        expect(isDisplayAddress('?displays')).toBe(false);
        expect(isDisplayAddress('?code=display')).toBe(false);
    });
});

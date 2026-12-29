import { describe, expect, it } from 'vitest';
import { isPhoneScreen } from '../../src/device/phone.ts';

// What is a phone, for the screen options (settings.md AP-9).

describe('isPhoneScreen', () => {
    it('is a phone by its smallest side, either way up', () => {
        expect(isPhoneScreen({ width: 390, height: 844 })).toBe(true);
        expect(isPhoneScreen({ width: 932, height: 430 })).toBe(true);
    });

    it('is not a phone on a small tablet held upright, where the layout is narrow', () => {
        expect(isPhoneScreen({ width: 600, height: 960 })).toBe(false);
        expect(isPhoneScreen({ width: 744, height: 1133 })).toBe(false);
    });

    it('is not a phone on a computer', () => {
        expect(isPhoneScreen({ width: 1920, height: 1080 })).toBe(false);
    });
});

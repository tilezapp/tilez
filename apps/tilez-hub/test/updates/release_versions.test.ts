import { describe, expect, it } from 'vitest';
import { isOlderRelease } from '../../src/updates/release_versions.ts';

describe('a release older than the one that runs (#48)', () => {
    it('compares x.y.z first, whatever the build', () => {
        expect(isOlderRelease('1.0.4.11135', '1.0.5.11131+4955ef3', 4955)).toBe(true);
        expect(isOlderRelease('1.0.4.11135', '1.0.5.11131+4955ef3', 0)).toBe(true);
        expect(isOlderRelease('1.0.6.1011', '1.0.5.12311', 0)).toBe(false);
        expect(isOlderRelease('0.9.9.1011', '1.0.0.12311', 0)).toBe(true);
        expect(isOlderRelease('2.0.0.1011', '1.9.9.12311', 0)).toBe(false);
    });

    it('leaves the same x.y.z to the build, where the running build is known', () => {
        expect(isOlderRelease('1.0.5.11202', '1.0.5.11213', 5012)).toBe(false);
        expect(isOlderRelease('1.0.5.11141', '1.0.5.11131', 4955)).toBe(false);
    });

    it('compares the day too where the running build is not known: an image built without it (the owner, 2026-11-22)', () => {
        // A hub ran 1.0.5.11213, its image's own, and was offered 1.0.5.11202.
        expect(isOlderRelease('1.0.5.11202', '1.0.5.11213', 0)).toBe(true);
        expect(isOlderRelease('1.0.5.11212', '1.0.5.11213+4955ef3', 0)).toBe(true);
        expect(isOlderRelease('1.0.5.11213', '1.0.5.11213', 0)).toBe(false);
        expect(isOlderRelease('1.0.5.11221', '1.0.5.11213', 0)).toBe(false);
    });

    it('counts the days around the year, which they start again each year: more than half a year behind is next year', () => {
        expect(isOlderRelease('1.0.5.1011', '1.0.5.12311', 0)).toBe(false);
        expect(isOlderRelease('1.0.5.12301', '1.0.5.1021', 0)).toBe(true);
        expect(isOlderRelease('1.0.5.7011', '1.0.5.12311', 0)).toBe(true);
    });

    it('cannot tell for a version that is not one', () => {
        expect(isOlderRelease('dev', '1.0.5.11131', 0)).toBe(false);
        expect(isOlderRelease('1.0.4.11135', '', 0)).toBe(false);
        expect(isOlderRelease('1.0.5', '1.0.5.11131', 0)).toBe(false);
    });
});

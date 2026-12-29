import { describe, expect, it } from 'vitest';
import { OWN_BUILD } from '../../src/diagnostics/app_version.ts';
import { buildNumber } from '../../vite/build_number.ts';

const repository = (isShallow: boolean) => (...args: string[]) : string => (args[0] === 'rev-parse' ? String(isShallow) : '947');

describe('buildNumber', () => {
    it('counts the commits for a build of ours, and gives 0 where it cannot', () => {
        expect(buildNumber({ given: undefined, isOfficial: true, git: repository(false) })).toBe(947);
        expect(buildNumber({ given: undefined, isOfficial: true, git: repository(true) })).toBe(0);
        expect(buildNumber({ given: undefined, isOfficial: true, git: () => undefined })).toBe(0);
    });

    it('puts someone\'s own build above any release, and within what every shell can read', () => {
        expect(buildNumber({ given: undefined, isOfficial: false, git: repository(false) })).toBe(OWN_BUILD);
        // Kotlin's Int.
        expect(OWN_BUILD).toBeLessThan(2 ** 31);
    });

    it('takes what CASA_BUILD says first', () => {
        expect(buildNumber({ given: '12', isOfficial: false, git: repository(false) })).toBe(12);
        expect(buildNumber({ given: '', isOfficial: true, git: repository(false) })).toBe(947);
    });
});

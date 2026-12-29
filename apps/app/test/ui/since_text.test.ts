import { describe, expect, it } from 'vitest';
import { sinceText } from '../../src/ui/since_text.ts';

describe('sinceText', () => {
    const now = new Date('2026-11-04T18:00:00Z');

    it('says how long ago, up to a week', () => {
        expect(sinceText('2026-11-04T17:59:30Z', now, 'en')).toBe('now');
        expect(sinceText('2026-11-04T17:55:00Z', now, 'en')).toBe('5 minutes ago');
        expect(sinceText('2026-11-04T15:00:00Z', now, 'en')).toBe('3 hours ago');
        expect(sinceText('2026-11-03T18:00:00Z', now, 'en')).toBe('yesterday');
    });

    it('gives the date after a week, with the year when it is another', () => {
        expect(sinceText('2026-10-03T12:00:00Z', now, 'en-GB')).toBe('3 Oct');
        expect(sinceText('2025-10-03T12:00:00Z', now, 'en-GB')).toBe('3 Oct 2025');
    });
});

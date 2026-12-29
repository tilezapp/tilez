import { describe, expect, it } from 'vitest';
import { dateAfter, isoDate, localDate, localMidnight, localParts, localTime } from '../src/time_zone.ts';

// Brussels changed its clocks on 2026-10-25 at 03:00 (CEST, +02:00) back to 02:00 (CET, +01:00).

const TZ = 'Europe/Brussels';

describe('time zone', () => {
    it('finds the local date and time at a moment', () => {
        expect(localParts(Date.parse('2026-10-23T08:14:00Z'), TZ)).toEqual({ year: 2026, month: 10, day: 23, hour: 10, minute: 14, second: 0 });
        expect(localParts(Date.parse('2026-10-29T23:30:00Z'), TZ)).toEqual({ year: 2026, month: 10, day: 30, hour: 0, minute: 30, second: 0 });
        expect(localDate(Date.parse('2026-10-29T23:30:00Z'), TZ)).toBe('2026-10-30');
        expect(localDate(Date.parse('2026-10-29T23:30:00Z'), 'UTC')).toBe('2026-10-29');
    });

    it('finds the moment of a local hour, across the clock change', () => {
        expect(new Date(localTime(2026, 10, 24, 18, TZ)).toISOString()).toBe('2026-10-24T16:00:00.000Z');
        // After the change, Brussels is UTC+1.
        expect(new Date(localTime(2026, 10, 25, 6, TZ)).toISOString()).toBe('2026-10-25T05:00:00.000Z');
        // A day past the month's end is the next month's.
        expect(new Date(localTime(2026, 10, 32, 6, TZ)).toISOString()).toBe('2026-11-01T05:00:00.000Z');
        expect(new Date(localMidnight('2026-10-25', TZ)).toISOString()).toBe('2026-10-24T22:00:00.000Z');
        expect(new Date(localMidnight('2026-10-26', TZ)).toISOString()).toBe('2026-10-25T23:00:00.000Z');
    });

    it('writes and steps dates', () => {
        expect(isoDate(2026, 3, 5)).toBe('2026-03-05');
        expect(dateAfter('2026-10-31')).toBe('2026-11-01');
        expect(dateAfter('2026-12-31')).toBe('2027-01-01');
        expect(dateAfter('2028-02-28')).toBe('2028-02-29');
    });
});

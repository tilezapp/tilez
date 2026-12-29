import { describe, expect, it } from 'vitest';
import { datePatternHasSeconds, datePatternProblem, formatDatePattern, isTimeZone } from '../src/date_pattern.ts';

// Thursday 5 November 2026, 08:04:09 UTC: 09:04:09 in Brussels (CET), 03:04:09 in New York (EST).
const MOMENT = Date.parse('2026-11-05T08:04:09Z');
const BRUSSELS = { locale: 'en-GB', timeZone: 'Europe/Brussels' };

describe('date pattern', () => {
    it('writes numbers, padded to the count', () => {
        expect(formatDatePattern(MOMENT, 'yyyy-MM-dd HH:mm:ss', BRUSSELS)).toBe('2026-11-05 09:04:09');
        expect(formatDatePattern(MOMENT, 'd/M/yy H:m:s', BRUSSELS)).toBe('5/11/26 9:4:9');
        expect(formatDatePattern(MOMENT, 'y', BRUSSELS)).toBe('2026');
    });

    it('writes the hour of a 12-hour clock with AM or PM', () => {
        expect(formatDatePattern(MOMENT, 'h:mm a', { locale: 'en-US', timeZone: 'America/New_York' })).toBe('3:04 AM');
        expect(formatDatePattern(Date.parse('2026-11-05T12:30:00Z'), 'hh:mm a', { locale: 'en-US', timeZone: 'UTC' })).toBe('12:30 PM');
        expect(formatDatePattern(Date.parse('2026-11-05T00:30:00Z'), 'h:mm a', { locale: 'en-US', timeZone: 'UTC' })).toBe('12:30 AM');
    });

    it('names days and months in the locale', () => {
        expect(formatDatePattern(MOMENT, 'EEEE d MMMM yyyy', BRUSSELS)).toBe('Thursday 5 November 2026');
        expect(formatDatePattern(MOMENT, 'EEE d MMM', BRUSSELS)).toBe('Thu 5 Nov');
        expect(formatDatePattern(MOMENT, 'EEEE d MMMM', { locale: 'nl-BE', timeZone: 'Europe/Brussels' })).toBe('donderdag 5 november');
        // A month within a date and on its own (Polish: "listopada", "listopad").
        expect(formatDatePattern(MOMENT, 'd MMMM', { locale: 'pl', timeZone: 'UTC' })).toBe('5 listopada');
        expect(formatDatePattern(MOMENT, 'LLLL', { locale: 'pl', timeZone: 'UTC' })).toBe('listopad');
    });

    it('takes the date and time in the time zone', () => {
        // Just before midnight in UTC is the next day in Tokyo.
        const late = Date.parse('2026-11-05T23:30:00Z');
        expect(formatDatePattern(late, 'EEEE d HH:mm', { locale: 'en-GB', timeZone: 'UTC' })).toBe('Thursday 5 23:30');
        expect(formatDatePattern(late, 'EEEE d HH:mm', { locale: 'en-GB', timeZone: 'Asia/Tokyo' })).toBe('Friday 6 08:30');
    });

    it('keeps quoted text and other characters as they are', () => {
        expect(formatDatePattern(MOMENT, "HH'h'mm", BRUSSELS)).toBe('09h04');
        expect(formatDatePattern(MOMENT, "'Week of' d MMM", BRUSSELS)).toBe('Week of 5 Nov');
        expect(formatDatePattern(MOMENT, "HH 'o''clock'", BRUSSELS)).toBe("09 o'clock");
        expect(formatDatePattern(MOMENT, "d''MM", BRUSSELS)).toBe("5'11");
        expect(formatDatePattern(MOMENT, 'HH.mm · dd.MM.', BRUSSELS)).toBe('09.04 · 05.11.');
    });

    it('says what is wrong with a pattern', () => {
        expect(datePatternProblem('EEEE d MMMM')).toBeUndefined();
        expect(datePatternProblem('')).toBeUndefined();
        expect(datePatternProblem('HH:mm tt')).toMatch(/"t" is not a letter/);
        expect(datePatternProblem('dddd')).toMatch(/at most 2 "d"/);
        expect(datePatternProblem("HH 'h")).toMatch(/not closed/);
        expect(() => formatDatePattern(MOMENT, 'HH:mm tt')).toThrow(/"t"/);
    });

    it('knows which patterns show the seconds', () => {
        expect(datePatternHasSeconds('HH:mm:ss')).toBe(true);
        expect(datePatternHasSeconds('HH:mm')).toBe(false);
        expect(datePatternHasSeconds("HH:mm 's'")).toBe(false);
    });

    it('knows time zones by name', () => {
        expect(isTimeZone('Europe/Brussels')).toBe(true);
        expect(isTimeZone('UTC')).toBe(true);
        expect(isTimeZone('Europe/Atlantis')).toBe(false);
    });
});

import { describe, expect, it } from 'vitest';
import { describeDuration, intervalFitting, parseDuration } from '../src/duration.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('durations', () => {
    it('reads a duration with its unit', () => {
        expect(parseDuration('15m')).toBe(15 * 60_000);
        expect(parseDuration(' 24h ')).toBe(DAY);
        expect(parseDuration('7d')).toBe(7 * DAY);
        expect(parseDuration('1.5h')).toBe(1.5 * HOUR);
        expect(parseDuration('0m')).toBeUndefined();
        expect(parseDuration('soon')).toBeUndefined();
        expect(parseDuration('15')).toBeUndefined();
    });

    it('says a duration in words, in the largest unit that fits', () => {
        expect(['30s', '1m', '10m', '90s', '1h', '1.5h', '24h', '7d'].map((text) => describeDuration(parseDuration(text)!))).toEqual(['30 seconds', '1 minute', '10 minutes', '90 seconds', '1 hour', '90 minutes', '1 day', '1 week']);
    });

    it('finds the shortest round interval that fits a period', () => {
        expect(intervalFitting(HOUR, 500)).toBe('1m');
        expect(intervalFitting(12 * HOUR, 500)).toBe('2m');
        expect(intervalFitting(DAY, 500)).toBe('5m');
        expect(intervalFitting(7 * DAY, 500)).toBe('30m');
        expect(intervalFitting(30 * DAY, 500)).toBe('2h');
        expect(intervalFitting(7 * DAY, 5000)).toBe('5m');
        expect(intervalFitting(3650 * DAY, 500)).toBe('1w');
    });
});

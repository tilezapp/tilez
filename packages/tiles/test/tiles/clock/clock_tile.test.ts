import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import { clockContent, clockTickMs, dialPlace, handAngles, msUntilTick, type ClockTile } from '../../../src/tiles/clock/clock_tile.ts';

// The clock tile (docs/specs/clock-tile.md).

const layout = { x: 1, y: 1, width: 8, height: 6 };
const clockTile = (options: Record<string, unknown>) : ClockTile => TileSchema.parse({ type: 'clock', layout, options }) as ClockTile;

// Thursday 5 November 2026, 14:07:30 UTC: 15:07:30 in Brussels, 09:07:30 in New York.
const MOMENT = Date.parse('2026-11-05T14:07:30Z');
const BRUSSELS = 'Europe/Brussels';

describe('clock tile', () => {
    it('shows the time, digital, without the date, by default (CL-1, CL-2)', () => {
        expect(clockContent(clockTile({ timeZone: BRUSSELS }), MOMENT, 'en-GB')).toEqual({ kind: 'digital', time: '15:07', date: undefined });
    });

    it('writes the time and the date as the locale does where no format is given (CL-3)', () => {
        const tile = clockTile({ showDate: true, timeZone: 'America/New_York' });
        expect(clockContent(tile, MOMENT, 'en-US')).toEqual({ kind: 'digital', time: '9:07 AM', date: 'Thursday, November 5' });
        expect(clockContent(clockTile({ showDate: true, timeZone: BRUSSELS }), MOMENT, 'nl-BE')).toEqual({ kind: 'digital', time: '15:07', date: 'donderdag 5 november' });
    });

    it('writes them by their formats (CL-4)', () => {
        const tile = clockTile({ showDate: true, timeFormat: 'HH:mm:ss', dateFormat: 'dd/MM/yyyy', timeZone: BRUSSELS });
        expect(clockContent(tile, MOMENT, 'en-GB')).toEqual({ kind: 'digital', time: '15:07:30', date: '05/11/2026' });
        expect(clockContent(clockTile({ showTime: false, showDate: true, dateFormat: 'EEEE', timeZone: BRUSSELS }), MOMENT, 'en-GB')).toEqual({ kind: 'digital', time: undefined, date: 'Thursday' });
    });

    it('shows the time in its time zone, the date too (CL-6)', () => {
        // 23:30 in UTC is already Friday in Tokyo.
        const late = Date.parse('2026-11-05T23:30:00Z');
        expect(clockContent(clockTile({ showDate: true, dateFormat: 'EEE', timeZone: 'Asia/Tokyo' }), late, 'en-GB')).toEqual({ kind: 'digital', time: '08:30', date: 'Fri' });
        expect(clockContent(clockTile({ showDate: true, dateFormat: 'EEE', timeZone: 'UTC' }), late, 'en-GB')).toEqual({ kind: 'digital', time: '23:30', date: 'Thu' });
    });

    it('refuses formats and time zones it cannot read, when the file is read (CL-4, CL-6)', () => {
        expect(TileSchema.safeParse({ type: 'clock', layout, options: { timeFormat: 'HH:mm tt' } }).success).toBe(false);
        expect(TileSchema.safeParse({ type: 'clock', layout, options: { timeZone: 'Europe/Atlantis' } }).success).toBe(false);
    });

    it('says so where the time zone is unknown to this device (CL-6)', () => {
        const tile = { ...clockTile({}), options: { ...clockTile({}).options, timeZone: 'Europe/Atlantis' } };
        expect(clockContent(tile, MOMENT, 'en-GB')).toEqual({ kind: 'problem', text: 'Unknown time zone' });
    });

    it('turns the hands, each moving on with the smaller one (CL-5)', () => {
        // 15:07:30: the hour hand a little past three, the minute hand at 7.5 minutes.
        expect(handAngles(MOMENT, BRUSSELS)).toEqual({ hour: 93.5, minute: 45, second: 180 });
        expect(handAngles(Date.parse('2026-11-05T11:00:00Z'), BRUSSELS)).toEqual({ hour: 0, minute: 0, second: 0 });
        expect(clockContent(clockTile({ face: 'analog', secondsHand: true, timeZone: BRUSSELS }), MOMENT, 'en-GB')).toEqual({ kind: 'analog', hands: { hour: 93.5, minute: 45, second: 180 }, showSeconds: true, date: undefined });
    });

    it('shows an analog clock without the time as its date (CL-2)', () => {
        expect(clockContent(clockTile({ face: 'analog', showTime: false, showDate: true, dateFormat: 'd MMM', timeZone: BRUSSELS }), MOMENT, 'en-GB')).toEqual({ kind: 'digital', time: undefined, date: '5 Nov' });
    });

    it('ticks every second only where it shows the seconds (CL-8)', () => {
        expect(clockTickMs(clockTile({}))).toBe(60_000);
        expect(clockTickMs(clockTile({ timeFormat: 'HH:mm:ss' }))).toBe(1_000);
        expect(clockTickMs(clockTile({ face: 'analog' }))).toBe(60_000);
        expect(clockTickMs(clockTile({ face: 'analog', secondsHand: true }))).toBe(1_000);
        // The seconds hand of a digital clock, or seconds in the format of an analog one, show nothing.
        expect(clockTickMs(clockTile({ secondsHand: true }))).toBe(60_000);
        expect(clockTickMs(clockTile({ face: 'analog', timeFormat: 'HH:mm:ss' }))).toBe(60_000);
        // Just after the next whole minute.
        expect(msUntilTick(Date.parse('2026-11-05T14:07:30Z'), 60_000)).toBe(30_020);
    });

    it('puts the dial in the middle, and the date below it (CL-5)', () => {
        expect(dialPlace(200, 100, false)).toEqual({ centerX: 100, centerY: 50, radius: 50, date: undefined });

        const place = dialPlace(100, 200, true);
        expect(place.radius).toBe(50);
        expect(place.date?.height).toBeCloseTo(32);
        // The dial, the gap and the date centered together.
        expect(place.centerY - place.radius).toBeCloseTo(200 - (place.date!.top + place.date!.height));
    });
});

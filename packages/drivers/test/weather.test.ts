import { describe, expect, it } from 'vitest';
import { isWeatherForecast, WEATHER_KINDS } from '@tilez/driver-sdk';
import { localDate, localTime } from '@tilez/util';
import { buildForecast, conditionOf, currentValues, dominant, periodBounds, type CurrentRecord, type DayRecord, type HourRecord } from '../src/weather.ts';

// The forecast and the current conditions made of a service's records (docs/specs/weather.md WD-4,
// WD-6 to WD-10), with records made by hand: Brussels, Friday 23 October 2026, 10:14 local time. The
// clock change of 2026-10-25 (03:00 → 02:00) falls in the forecast.

const TZ = 'Europe/Brussels';
const HOUR = 3_600_000;
const NOW = localTime(2026, 10, 23, 10, TZ) + 14 * 60_000;
const FIRST = NOW - 14 * 60_000 - 3 * HOUR;
const at = (time: number) : string => new Date(time).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit' });
const rain = conditionOf('rain', 'rain', false);
const clear = conditionOf('clear', 'clear sky', false);

/** Five days of hours from 07:00: warmer by the hour, rain until 14:00 on Friday, then clear. */
const HOURS: HourRecord[] = Array.from({ length: 120 }, (_, index) => ({
    time: FIRST + index * HOUR,
    temperature: 5 + index * 0.1,
    condition: index < 7 ? rain : clear,
    rain: index < 7 ? 1.25 : 0,
    snow: 0,
    chance: index < 7 ? 0.9 : 0,
    wind: 5 + (index % 5),
    gust: 12,
    windDirection: 180,
}));
/** Ten days, from yesterday. */
const DAYS: DayRecord[] = Array.from({ length: 10 }, (_, index) => ({ date: localDate(localTime(2026, 10, 22 + index, 12, TZ), TZ), min: 5, max: 12, condition: { ...rain, icon: 'x' }, rain: 12.16, snow: 0, chance: 1, wind: 10 }));
const INPUT = { location: { lat: 50.85, lon: 4.35, timeZone: TZ }, hours: HOURS, days: DAYS, updated: NOW };

describe('kinds of weather (WD-10)', () => {
    it('have an icon each, by day and by night', () => {
        for (const kind of WEATHER_KINDS) {
            expect(conditionOf(kind, '', false).icon).toMatch(/^[a-z-]+$/);
        }

        expect(conditionOf('clear', 'clear sky', false)).toEqual({ kind: 'clear', description: 'clear sky', icon: 'sun' });
        expect(conditionOf('clear', 'clear sky', true).icon).toBe('moon');
    });

    it('are the most frequent of several, ties to the more severe', () => {
        const kinds = (...names: ('rain' | 'cloudy' | 'snow')[]) => names.map((kind) => conditionOf(kind, kind, false));

        expect(dominant(kinds('cloudy', 'rain', 'cloudy'))?.kind).toBe('cloudy');
        expect(dominant(kinds('cloudy', 'rain'))?.kind).toBe('rain');
        expect(dominant(kinds('snow', 'rain'))?.kind).toBe('snow');
        expect(dominant([])).toBeUndefined();
    });
});

describe('days and nights at the place', () => {
    it('are cut at 06:00 and 18:00, from the slot in progress to the end of the third day ahead', () => {
        const bounds = periodBounds(NOW, TZ);

        expect(bounds.map((each) => `${each.part} ${at(each.start)}`)).toEqual([
            'day Fri 06:00', 'night Fri 18:00', 'day Sat 06:00', 'night Sat 18:00', 'day Sun 06:00', 'night Sun 18:00', 'day Mon 06:00', 'night Mon 18:00',
        ]);
        // The night of the clock change is 13 hours long.
        expect((bounds[3]!.end - bounds[3]!.start) / HOUR).toBe(13);
        // Before 06:00, the night in progress began the evening before.
        expect(at(periodBounds(localTime(2026, 10, 24, 3, TZ), TZ)[0]!.start)).toBe('Fri 18:00');
    });
});

describe('the forecast (WD-6 to WD-9)', () => {
    const forecast = buildForecast(INPUT, NOW, 'metric');

    it('is one by the contract, with 48 hours from the current one, wind in km/h', () => {
        expect(isWeatherForecast(forecast)).toBe(true);
        expect(forecast).toMatchObject({ location: { lat: 50.85, lon: 4.35, timeZone: TZ }, units: { temperature: '°C', wind: 'km/h', rain: 'mm' }, updated: NOW });
        expect(forecast.hourly).toHaveLength(48);
        expect(at(forecast.hourly[0]!.time)).toBe('Fri 10:00');
        expect(forecast.hourly[0]).toMatchObject({ temperature: 5.3, wind: 29, gust: 43, rain: 1.3, chance: 0.9 });
    });

    it('works out every slot from its hours: the one in progress from the current hour on', () => {
        expect(forecast.periods).toHaveLength(8);

        // Friday from 10:00 to 18:00: the highest temperature, the wind as a range, the rain summed; dry in its second half.
        expect(forecast.periods[0]).toMatchObject({ part: 'day', temperature: 6, wind: 32, windLowest: 18, gust: 43, rain: 5.2, chance: 0.9, condition: { kind: 'rain' }, becomes: { kind: 'clear', icon: 'sun' } });
        // The night: the lowest, with the night's icon.
        expect(forecast.periods[1]).toMatchObject({ part: 'night', temperature: 6.1, rain: 0, condition: { kind: 'clear', icon: 'moon' } });
        expect(forecast.periods[1]).not.toHaveProperty('becomes');
    });

    it('gives 8 days from today, each from the place\'s midnight, with the day\'s icon', () => {
        expect(forecast.daily.map((day) => day.date)).toEqual(['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30']);
        expect(forecast.daily[0]).toMatchObject({ min: 5, max: 12, rain: 12.2, chance: 1, condition: { icon: 'cloud-rain' } });
        // Also on the day of the clock change (25 hours).
        expect(forecast.daily.slice(0, 4).map((day) => new Date(day.time).toISOString())).toEqual(['2026-10-22T22:00:00.000Z', '2026-10-23T22:00:00.000Z', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z']);
    });

    it('leaves out the slots beyond the hours there are', () => {
        expect(buildForecast({ ...INPUT, hours: HOURS.slice(0, 20) }, NOW, 'metric').periods).toHaveLength(2);
    });

    it('is in °F, mph and inches for who asks for them', () => {
        const imperial = buildForecast(INPUT, NOW, 'imperial');

        expect(imperial.units).toEqual({ temperature: '°F', wind: 'mph', rain: 'in' });
        expect(imperial.hourly[0]).toMatchObject({ temperature: 41.54, wind: 18 });
        expect(imperial.daily[0]!.rain).toBe(0.48);
    });
});

describe('the current conditions (WD-4)', () => {
    const record: CurrentRecord = { temperature: 12.44, humidity: 82, visibility: 9960, wind: 7.8, windDirection: 181, rain: 0.2, snow: 0, condition: rain, sunrise: Date.parse('2026-10-23T06:19:00Z'), sunset: Date.parse('2026-10-23T16:35:00Z') };

    it('are given by name, in the units asked, null where not known', () => {
        expect(currentValues(record, 'metric', TZ)).toMatchObject({ temperature: 12.44, humidity: 82, visibility: 10, wind: 28, gust: null, windFrom: 'S', rain: 0.2, condition: 'rain', icon: 'cloud-rain', sunrise: '08:19', sunset: '18:35', dewPoint: null });
        expect(currentValues(record, 'imperial', TZ)).toMatchObject({ temperature: 54.39, wind: 17, rain: 0.01 });
    });
});

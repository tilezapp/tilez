// The demo home's world (demo-driver spec DM-3, DM-6, DM-13): local time in Belgium, seeded noise,
// the sun at 51° N, and the weather, each a function of the time. A day's weather is drawn from the
// seed and the date, with spells over a few days, so that the forecast, the current conditions, the
// weather station and the solar panels agree. The forecast is the same weather seen from earlier,
// with an error that grows with the time ahead, given as the records that `weather.ts` makes a
// forecast and the current values of, as it does of Tilez Cloud's.

import type { WeatherCondition } from '@tilez/driver-sdk';
import { localDate, localParts } from '@tilez/util';
import { conditionOf, type CurrentRecord, type DayRecord, type ForecastInput, type HourRecord } from './weather.ts';

export const TIME_ZONE = 'Europe/Brussels';
export const LATITUDE = 51.05;
export const LONGITUDE = 4.4;
export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

const RADIANS = Math.PI / 180;

export const clamp = (value: number, low: number, high: number) : number => Math.min(high, Math.max(low, value));
const round = (value: number, places = 1) : number => Math.round(value * 10 ** places) / 10 ** places;

// ---- Noise ----------------------------------------------------------------------------------------

/** FNV-1a, 32 bits. */
function hash(text: string) : number {
    let value = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        value ^= text.charCodeAt(index);
        value = Math.imul(value, 0x01000193);
    }

    return value >>> 0;
}

/** A number in [0, 1) for the seed and the keys, always the same for the same ones (a mulberry32 step). */
export function random(seed: string, ...keys: readonly (string | number)[]) : number {
    let value = (hash(`${seed}|${keys.join('|')}`) + 0x6d2b79f5) >>> 0;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
}

/** Noise in [-1, 1] that changes smoothly with `x`, one new value per whole step of it. */
export function smooth(seed: string, key: string, x: number) : number {
    const step = Math.floor(x);
    const from = random(seed, key, step) * 2 - 1;
    const to = random(seed, key, step + 1) * 2 - 1;
    const weight = (1 - Math.cos(Math.PI * (x - step))) / 2;

    return from + (to - from) * weight;
}

// ---- Local time -----------------------------------------------------------------------------------

export interface LocalTime {
    /** Minutes since local midnight. */
    readonly minute: number;
    /** Hours since local midnight, with their fraction. */
    readonly hour: number;
    /** Local days since 1970-01-01: the same number for the whole local day. */
    readonly dayIndex: number;
    readonly dayOfYear: number;
    readonly month: number;
    /** 0 Sunday to 6 Saturday. */
    readonly weekday: number;
    /** When the local day began. */
    readonly midnight: number;
}

const offsets = new Map<number, number>();

/** How far Brussels is ahead of UTC at `time` (one or two hours), from the hour's cache. */
function offsetAt(time: number) : number {
    const hour = Math.floor(time / HOUR);
    let offset = offsets.get(hour);
    if (offset === undefined) {
        const local = localParts(hour * HOUR, TIME_ZONE);
        offset = Date.UTC(local.year, local.month - 1, local.day, local.hour) - hour * HOUR;
        offsets.set(hour, offset);
    }

    return offset;
}

export function localTimeOf(time: number) : LocalTime {
    const local = time + offsetAt(time);
    const dayIndex = Math.floor(local / DAY);
    const intoDay = local - dayIndex * DAY;
    const date = new Date(dayIndex * DAY);
    const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1) / DAY;

    return {
        minute: Math.floor(intoDay / MINUTE),
        hour: intoDay / HOUR,
        dayIndex,
        dayOfYear: dayIndex - yearStart + 1,
        month: date.getUTCMonth() + 1,
        weekday: date.getUTCDay(),
        midnight: time - intoDay,
    };
}

/** The moment of a local time of day (minutes) on the local day of `time`. */
export const atMinute = (time: number, minute: number) : number => localTimeOf(time).midnight + minute * MINUTE;

// ---- The sun ----------------------------------------------------------------------------------------

const declination = (dayOfYear: number) : number => 23.44 * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365) * RADIANS;

/** The sun's height above the horizon, in degrees. */
export function sunElevation(time: number) : number {
    const { dayOfYear } = localTimeOf(time);
    const solarHour = ((time % DAY) / HOUR + LONGITUDE / 15 + 24) % 24;
    const hourAngle = 15 * (solarHour - 12) * RADIANS;
    const latitude = LATITUDE * RADIANS;
    const delta = declination(dayOfYear);

    return Math.asin(Math.sin(latitude) * Math.sin(delta) + Math.cos(latitude) * Math.cos(delta) * Math.cos(hourAngle)) / RADIANS;
}

/** Sunrise and sunset on the local day of `time`. */
export function sunTimes(time: number) : { sunrise: number; sunset: number } {
    const { dayIndex, dayOfYear } = localTimeOf(time);
    const latitude = LATITUDE * RADIANS;
    const delta = declination(dayOfYear);
    const cosine = (Math.sin(-0.833 * RADIANS) - Math.sin(latitude) * Math.sin(delta)) / (Math.cos(latitude) * Math.cos(delta));
    const halfDay = Math.acos(clamp(cosine, -1, 1)) / RADIANS / 15;
    const noon = dayIndex * DAY + (12 - LONGITUDE / 15) * HOUR;

    return { sunrise: noon - halfDay * HOUR, sunset: noon + halfDay * HOUR };
}

// ---- The weather -----------------------------------------------------------------------------------

/** What a day is like: its clouds (0 to 1), how wet (0 to 1), its wind (m/s), how much warmer than usual. */
interface DayWeather {
    readonly cloud: number;
    readonly wet: number;
    readonly wind: number;
    readonly warmth: number;
    readonly storm: number;
}

/** The day's weather, from the seed and the day: spells of a few days, and each day its own. */
function dayWeather(seed: string, dayIndex: number) : DayWeather {
    const cloud = clamp(0.5 + 0.45 * smooth(seed, 'cloud', dayIndex / 3) + 0.2 * (random(seed, 'cloud-day', dayIndex) * 2 - 1), 0, 1);
    const wet = clamp((cloud - 0.55) / 0.4 + 0.3 * (random(seed, 'wet', dayIndex) - 0.5), 0, 1);
    const storm = random(seed, 'storm', dayIndex) > 0.93 ? 1 : 0;

    return {
        cloud,
        wet,
        wind: 1.5 + 6 * ((smooth(seed, 'wind', dayIndex / 2.5) + 1) / 2) ** 2 + 2 * random(seed, 'wind-day', dayIndex) + 8 * storm,
        warmth: 3 * smooth(seed, 'warmth', dayIndex / 4),
        storm,
    };
}

/** Days blended at their edges, so that nothing jumps at midnight. */
function blendedDay(seed: string, time: number) : DayWeather {
    const { dayIndex, hour } = localTimeOf(time);
    const x = dayIndex + hour / 24 - 0.5;
    const from = dayWeather(seed, Math.floor(x));
    const to = dayWeather(seed, Math.floor(x) + 1);
    const weight = (1 - Math.cos(Math.PI * (x - Math.floor(x)))) / 2;
    const mix = (a: number, b: number) : number => a + (b - a) * weight;

    return { cloud: mix(from.cloud, to.cloud), wet: mix(from.wet, to.wet), wind: mix(from.wind, to.wind), warmth: mix(from.warmth, to.warmth), storm: weight < 0.5 ? from.storm : to.storm };
}

/** The usual temperature of the day of the year: about 3 °C in January, 18 °C in July. */
export const usualTemperature = (dayOfYear: number) : number => 10.5 - 7.5 * Math.cos((2 * Math.PI * (dayOfYear - 15)) / 365);

/** What the weather is made of at a moment, before it is named. */
export interface RawWeather {
    readonly time: number;
    readonly temperature: number;
    /** 0 clear to 1 overcast. */
    readonly cloud: number;
    /** mm per hour, rain or snow. */
    readonly precipitation: number;
    /** m/s. */
    readonly wind: number;
    readonly gust: number;
    readonly windDirection: number;
    readonly humidity: number;
    readonly pressure: number;
    readonly storm: number;
    readonly foggy: boolean;
}

const rawCache = new Map<string, RawWeather>();

/** The weather at `time`, to the minute: the day's energy asks for the same minutes many times. */
export function rawWeatherAt(seed: string, time: number) : RawWeather {
    const minute = Math.floor(time / MINUTE) * MINUTE;
    const key = `${seed}|${minute}`;
    let raw = rawCache.get(key);
    if (!raw) {
        if (rawCache.size >= 20_000) {
            rawCache.clear();
        }
        raw = weatherOfMinute(seed, minute);
        rawCache.set(key, raw);
    }

    return raw;
}

function weatherOfMinute(seed: string, time: number) : RawWeather {
    const { dayIndex, dayOfYear, hour, month } = localTimeOf(time);
    const day = blendedDay(seed, time);
    const cloud = clamp(day.cloud + 0.25 * smooth(seed, 'cloud-hour', time / (2 * HOUR)), 0, 1);
    const shower = (smooth(seed, 'rain', time / (3 * HOUR)) + 1) / 2;
    const threshold = 1 - day.wet * 0.8;
    const precipitation = day.wet > 0 && shower > threshold ? (shower - threshold) * 14 * day.wet : 0;
    const amplitude = 3 + 4 * (1 - cloud);
    const temperature = usualTemperature(dayOfYear) + day.warmth + amplitude * Math.sin((2 * Math.PI * (hour - 9)) / 24) - (precipitation > 0 ? 1.5 : 0) + 0.3 * smooth(seed, 'temperature', time / (20 * MINUTE));
    const wind = Math.max(0.3, day.wind * (0.8 + 0.25 * Math.sin((2 * Math.PI * (hour - 8)) / 24)) + 1.2 * smooth(seed, 'wind-hour', time / (30 * MINUTE)));
    const humidity = clamp(52 + 30 * cloud + (precipitation > 0 ? 10 : 0) + 10 * Math.cos((2 * Math.PI * (hour - 4)) / 24), 30, 99);
    const autumnToSpring = month >= 10 || month <= 3;

    return {
        time,
        temperature,
        cloud,
        precipitation,
        wind,
        gust: wind * 1.6 + 2 * Math.abs(smooth(seed, 'gust', time / (10 * MINUTE))),
        windDirection: (225 + 90 * smooth(seed, 'direction', time / (12 * HOUR)) + 360) % 360,
        humidity,
        pressure: 1014 + 12 * smooth(seed, 'pressure', time / (2 * DAY)) - 8 * day.wet,
        storm: day.storm,
        foggy: autumnToSpring && hour >= 5 && hour <= 10 && humidity > 88 && wind < 2.5 && random(seed, 'fog', dayIndex) > 0.5,
    };
}

/** The kind of weather, and its words. */
function conditionAt(raw: RawWeather, isDark: boolean) : WeatherCondition {
    const snowing = raw.temperature < 1;

    if (raw.precipitation > 0.05) {
        if (raw.storm && !snowing && raw.temperature > 12) return conditionOf('thunderstorm', 'thunderstorm', isDark);
        if (snowing) return conditionOf('snow', raw.precipitation > 2 ? 'snow' : 'light snow', isDark);
        if (raw.precipitation > 4) return conditionOf('heavy-rain', 'heavy rain', isDark);
        if (raw.precipitation > 1) return conditionOf('rain', 'rain', isDark);

        return raw.cloud < 0.75 ? conditionOf('showers', 'light showers', isDark) : conditionOf('rain', 'light rain', isDark);
    }

    if (raw.foggy) return conditionOf('fog', 'fog', isDark);
    if (raw.cloud < 0.15) return conditionOf('clear', 'clear sky', isDark);
    if (raw.cloud < 0.35) return conditionOf('few-clouds', 'mostly clear', isDark);
    if (raw.cloud < 0.6) return conditionOf('partly-cloudy', 'partly cloudy', isDark);
    if (raw.cloud < 0.85) return conditionOf('cloudy', 'cloudy', isDark);

    return conditionOf('overcast', 'overcast', isDark);
}

/** How much of the sun's light comes through the clouds (0 to 1). */
export const clearness = (cloud: number) : number => 1 - 0.75 * cloud ** 1.5;

/** Sunlight on the ground, W/m². */
export const radiationOf = (raw: RawWeather) : number => 1000 * Math.max(0, Math.sin(sunElevation(raw.time) * RADIANS)) * clearness(raw.cloud);

const isNight = (time: number) : boolean => {
    const { sunrise, sunset } = sunTimes(time);
    return time < sunrise || time > sunset;
};

/** What falls, in mm, as rain or as snow by the temperature. */
function waterOf(amount: number, temperature: number) : { rain: number; snow: number } {
    const water = amount > 0.05 ? amount : 0;

    return temperature < 1 ? { rain: 0, snow: water } : { rain: water, snow: 0 };
}

const feelsLikeOf = (raw: RawWeather) : number => round(raw.temperature - (raw.temperature < 12 ? raw.wind * 0.35 : 0));

/** The weather now. */
export function currentRecord(seed: string, time: number) : CurrentRecord {
    const raw = rawWeatherAt(seed, time);

    return {
        temperature: round(raw.temperature),
        feelsLike: feelsLikeOf(raw),
        dewPoint: round(raw.temperature - (100 - raw.humidity) / 5),
        humidity: Math.round(raw.humidity),
        pressure: Math.round(raw.pressure),
        clouds: Math.round(raw.cloud * 100),
        uvIndex: round(Math.max(0, Math.sin(sunElevation(time) * RADIANS)) * 8 * (1 - 0.6 * raw.cloud)),
        visibility: raw.foggy ? 300 : 10_000,
        wind: raw.wind,
        gust: raw.gust,
        windDirection: Math.round(raw.windDirection),
        ...waterOf(raw.precipitation, raw.temperature),
        condition: conditionAt(raw, isNight(time)),
        ...sunTimes(time),
    };
}

/**
 * The weather at `target` as forecast at `now`: the truth with an error that grows to its most three
 * days ahead, drawn anew every six hours, so that the forecast changes and comes true as its time nears.
 */
function forecastAt(seed: string, target: number, now: number) : RawWeather {
    const raw = rawWeatherAt(seed, target);
    const error = clamp((target - now) / (3 * DAY), 0, 1);
    const issue = Math.floor(now / (6 * HOUR));
    const draw = (key: string) : number => smooth(seed, `forecast-${key}-${issue}`, target / (8 * HOUR));
    const cloud = clamp(raw.cloud + error * 0.35 * draw('cloud'), 0, 1);

    return {
        ...raw,
        temperature: raw.temperature + error * 2.5 * draw('temperature'),
        cloud,
        precipitation: Math.max(0, raw.precipitation + error * 1.5 * draw('rain')),
        wind: Math.max(0.3, raw.wind + error * 2 * draw('wind')),
    };
}

/** The record of a forecast hour. */
function hourRecord(raw: RawWeather) : HourRecord {
    const chance = raw.precipitation > 0.05 ? clamp(0.55 + raw.precipitation / 6, 0, 1) : clamp((raw.cloud - 0.6) * 1.2, 0, 0.4);

    return {
        time: raw.time,
        temperature: round(raw.temperature),
        feelsLike: feelsLikeOf(raw),
        chance: round(chance, 2),
        wind: raw.wind,
        gust: raw.gust,
        windDirection: Math.round(raw.windDirection),
        ...waterOf(raw.precipitation, raw.temperature),
        condition: conditionAt(raw, isNight(raw.time)),
    };
}

/** The record of a local day, from its forecast hours. */
function dayRecord(hours: readonly RawWeather[], noon: number) : DayRecord {
    const temperatures = hours.map((hour) => hour.temperature);
    const precipitation = hours.reduce((total, hour) => total + hour.precipitation, 0);
    const daytime = hours.filter((hour) => !isNight(hour.time));
    const cloud = daytime.reduce((total, hour) => total + hour.cloud, 0) / daytime.length;
    const wettest = hours.reduce((most, hour) => (hour.precipitation > most.precipitation ? hour : most));
    const windiest = hours.reduce((most, hour) => (hour.gust > most.gust ? hour : most));
    const isWet = precipitation > 1;

    return {
        date: localDate(noon, TIME_ZONE),
        min: round(Math.min(...temperatures)),
        max: round(Math.max(...temperatures)),
        chance: round(isWet ? clamp(0.5 + precipitation / 20, 0, 1) : clamp((cloud - 0.6) * 1.2, 0, 0.4), 2),
        wind: Math.max(...hours.map((hour) => hour.wind)),
        gust: windiest.gust,
        windDirection: Math.round(windiest.windDirection),
        ...waterOf(precipitation, wettest.temperature),
        condition: conditionAt(isWet ? { ...wettest, precipitation: Math.max(wettest.precipitation, 0.1) } : { ...wettest, precipitation: 0, foggy: false, cloud }, false),
        ...sunTimes(noon),
    };
}

/** Hours ahead: to the end of the third day ahead, whatever the hour now. */
const FORECAST_HOURS = 5 * 24;

/** What `buildForecast` takes: the place, the hours ahead, and 8 days from today. */
export function forecastInput(seed: string, now: number) : ForecastInput {
    const firstHour = Math.floor(now / HOUR) * HOUR;
    const today = localTimeOf(now).midnight;
    const days = Array.from({ length: 8 }, (_, index) => {
        const midnight = localTimeOf(today + index * DAY + 12 * HOUR).midnight;
        const hours = Array.from({ length: 24 }, (_unused, hour) => forecastAt(seed, midnight + hour * HOUR, now));

        return dayRecord(hours, midnight + 12 * HOUR);
    });

    return {
        location: { lat: LATITUDE, lon: LONGITUDE, timeZone: TIME_ZONE },
        hours: Array.from({ length: FORECAST_HOURS }, (_, index) => hourRecord(forecastAt(seed, firstHour + index * HOUR, now))),
        days,
        updated: now,
    };
}

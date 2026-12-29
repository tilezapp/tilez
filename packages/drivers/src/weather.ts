import type { ValueInfo, WeatherCondition, WeatherDay, WeatherForecast, WeatherHour, WeatherKind, WeatherPeriod, WeatherUnits } from '@tilez/driver-sdk';
import { localDate, localMidnight, localParts, localTime } from '@tilez/util';

// What a weather service's hours, days and present make: a `WeatherForecast` (the contract in
// `@tilez/driver-sdk`) for the forecast tile, and the current conditions by name (docs/specs/weather.md
// WD-4, WD-6 to WD-10). Tilez Cloud's weather and the demo's are both made here, so that they are the
// same to the tiles. What goes in is metric; what comes out is in the units asked.

const HOUR = 3_600_000;
/** Hours of the short term. */
const HOURS = 48;
/** Days of the long term: today and the 7 after. */
const DAYS = 8;
/** Day and night slots of the medium term: from the one in progress to the end of the third day. */
const DAY_STARTS = 6;
const NIGHT_STARTS = 18;

const round = (value: number, places = 1) : number => Math.round(value * 10 ** places) / 10 ** places;

// ---- What goes in ----------------------------------------------------------------------------------

interface Wind {
    /** m/s. */
    readonly wind: number;
    readonly gust?: number | undefined;
    /** Where it comes from, in degrees. */
    readonly windDirection?: number | undefined;
}

interface Water {
    /** mm. */
    readonly rain: number;
    /** mm of water. */
    readonly snow: number;
}

interface Sun {
    /** Ms since the epoch; none where the sun does not rise or does not set. */
    readonly sunrise?: number | undefined;
    readonly sunset?: number | undefined;
}

/** The hour that begins at `time`. */
export interface HourRecord extends Wind, Water {
    readonly time: number;
    /** °C. */
    readonly temperature: number;
    readonly feelsLike?: number | undefined;
    readonly condition: WeatherCondition;
    /** 0 to 1. */
    readonly chance: number;
}

export interface DayRecord extends Wind, Water, Sun {
    /** The local date at the place: `2026-10-25`. */
    readonly date: string;
    readonly min: number;
    readonly max: number;
    readonly condition: WeatherCondition;
    readonly chance: number;
}

/** The conditions now; the rain and snow, of the last hour. */
export interface CurrentRecord extends Wind, Water, Sun {
    readonly temperature: number;
    readonly feelsLike?: number | undefined;
    readonly dewPoint?: number | undefined;
    /** %. */
    readonly humidity?: number | undefined;
    /** hPa. */
    readonly pressure?: number | undefined;
    /** %. */
    readonly clouds?: number | undefined;
    readonly uvIndex?: number | undefined;
    /** Meters. */
    readonly visibility?: number | undefined;
    readonly condition: WeatherCondition;
}

// ---- Units -----------------------------------------------------------------------------------------

export type UnitSystem = 'metric' | 'imperial';

export function unitsOf(system: UnitSystem) : WeatherUnits {
    return system === 'imperial' ? { temperature: '°F', wind: 'mph', rain: 'in' } : { temperature: '°C', wind: 'km/h', rain: 'mm' };
}

const degreesOf = (celsius: number, system: UnitSystem) : number => round(system === 'imperial' ? celsius * 1.8 + 32 : celsius, 2);
const speedOf = (metersPerSecond: number, system: UnitSystem) : number => round(metersPerSecond * (system === 'imperial' ? 2.236_936 : 3.6), 0);
const amountOf = (millimeters: number, system: UnitSystem) : number => (system === 'imperial' ? round(millimeters / 25.4, 2) : round(millimeters, 1));

// ---- Kinds of weather and icons (weather.md §5) ----------------------------------------------------

const KIND_ICONS: Readonly<Record<WeatherKind, readonly [day: string, night: string]>> = {
    'clear': ['sun', 'moon'],
    'few-clouds': ['cloud-sun', 'cloud-moon'],
    'partly-cloudy': ['clouds-sun', 'clouds-moon'],
    'cloudy': ['cloud', 'cloud'],
    'overcast': ['clouds', 'clouds'],
    'fog': ['cloud-fog', 'cloud-fog'],
    'haze': ['sun-haze', 'smog'],
    'drizzle': ['cloud-drizzle', 'cloud-drizzle'],
    'showers': ['cloud-sun-rain', 'cloud-moon-rain'],
    'rain': ['cloud-rain', 'cloud-rain'],
    'heavy-rain': ['cloud-showers-heavy', 'cloud-showers-heavy'],
    'freezing-rain': ['cloud-hail-mixed', 'cloud-hail-mixed'],
    'sleet': ['cloud-sleet', 'cloud-sleet'],
    'snow-showers': ['cloud-snow', 'cloud-snow'],
    'snow': ['snowflake', 'snowflake'],
    'thunderstorm': ['cloud-bolt', 'cloud-bolt'],
    'squall': ['wind', 'wind'],
    'tornado': ['tornado', 'tornado'],
};

/** Severity: the order of `WEATHER_KINDS`, mildest first. */
const SEVERITY = Object.fromEntries(Object.keys(KIND_ICONS).map((kind, index) => [kind, index])) as Record<WeatherKind, number>;

const iconOf = (kind: WeatherKind, isNight: boolean) : string => KIND_ICONS[kind][isNight ? 1 : 0];

/** A kind of weather with its words, and its icon by day or by night. */
export function conditionOf(kind: WeatherKind, description: string, isNight: boolean) : WeatherCondition {
    return { kind, description, icon: iconOf(kind, isNight) };
}

/** The kind of `conditions` most often there, ties to the more severe; undefined for none. */
export function dominant(conditions: readonly WeatherCondition[]) : WeatherCondition | undefined {
    const counts = new Map<WeatherKind, { count: number; condition: WeatherCondition }>();

    for (const condition of conditions) {
        const entry = counts.get(condition.kind);

        counts.set(condition.kind, { count: (entry?.count ?? 0) + 1, condition: entry?.condition ?? condition });
    }

    return [...counts.values()].sort((one, other) => other.count - one.count || SEVERITY[other.condition.kind] - SEVERITY[one.condition.kind])[0]?.condition;
}

// ---- The forecast ----------------------------------------------------------------------------------

/** The wind's fields in the units asked, those there are. */
function windOf({ wind, gust, windDirection }: Wind, system: UnitSystem) : { wind: number; gust?: number; windDirection?: number } {
    return {
        wind: speedOf(wind, system),
        ...(gust === undefined ? {} : { gust: speedOf(gust, system) }),
        ...(windDirection === undefined ? {} : { windDirection }),
    };
}

const waterOf = ({ rain, snow }: Water, system: UnitSystem) : { rain: number; snow: number } => ({ rain: amountOf(rain, system), snow: amountOf(snow, system) });

function hourOf(record: HourRecord, system: UnitSystem) : WeatherHour {
    return {
        time: record.time,
        temperature: degreesOf(record.temperature, system),
        ...(record.feelsLike === undefined ? {} : { feelsLike: degreesOf(record.feelsLike, system) }),
        condition: record.condition,
        ...waterOf(record, system),
        chance: record.chance,
        ...windOf(record, system),
    };
}

function dayOf(record: DayRecord, system: UnitSystem, timeZone: string) : WeatherDay {
    return {
        date: record.date,
        time: localMidnight(record.date, timeZone),
        min: degreesOf(record.min, system),
        max: degreesOf(record.max, system),
        // By day, also where the weather is that of a dark morning.
        condition: { ...record.condition, icon: iconOf(record.condition.kind, false) },
        ...waterOf(record, system),
        chance: record.chance,
        ...windOf(record, system),
        ...(record.sunrise === undefined ? {} : { sunrise: record.sunrise }),
        ...(record.sunset === undefined ? {} : { sunset: record.sunset }),
    };
}

interface Bounds {
    readonly start: number;
    readonly end: number;
    readonly part: 'day' | 'night';
}

/** The day and night slots from the one in progress at `now` to the end of the third day ahead. */
export function periodBounds(now: number, timeZone: string) : Bounds[] {
    const here = localParts(now, timeZone);
    // The slot in progress starts at 06:00 or 18:00 today, or at 18:00 yesterday before 06:00.
    let { year, month, day } = here;
    let hour = here.hour >= NIGHT_STARTS ? NIGHT_STARTS : here.hour >= DAY_STARTS ? DAY_STARTS : NIGHT_STARTS;

    if (here.hour < DAY_STARTS) {
        day -= 1;
    }

    const last = localTime(here.year, here.month, here.day + 4, DAY_STARTS, timeZone);
    const bounds: Bounds[] = [];

    for (let start = localTime(year, month, day, hour, timeZone); start < last;) {
        const part = hour === DAY_STARTS ? 'day' : 'night';

        [day, hour] = hour === DAY_STARTS ? [day, NIGHT_STARTS] : [day + 1, DAY_STARTS];

        const end = localTime(year, month, day, hour, timeZone);

        bounds.push({ start, end, part });
        start = end;
        ({ year, month, day } = localParts(end, timeZone));
    }

    return bounds;
}

/** A slot worked out from its hours (WD-7, WD-8). */
function periodOf(bounds: Bounds, hours: readonly WeatherHour[]) : WeatherPeriod {
    const temperatures = hours.map((hour) => hour.temperature);
    const windiest = hours.reduce((most, hour) => (hour.wind > most.wind ? hour : most));
    const gusts = hours.flatMap((hour) => (hour.gust === undefined ? [] : [hour.gust]));
    const half = Math.ceil(hours.length / 2);
    const first = dominant(hours.slice(0, half).map((hour) => hour.condition))!;
    const second = dominant(hours.slice(half).map((hour) => hour.condition));
    // A night slot draws the night icons, also for its hours before sunset and after sunrise.
    const atPart = (condition: WeatherCondition) : WeatherCondition => ({ ...condition, icon: iconOf(condition.kind, bounds.part === 'night') });

    return {
        ...bounds,
        temperature: bounds.part === 'day' ? Math.max(...temperatures) : Math.min(...temperatures),
        condition: atPart(first),
        ...(second && second.kind !== first.kind ? { becomes: atPart(second) } : {}),
        rain: round(hours.reduce((sum, hour) => sum + hour.rain, 0), 2),
        snow: round(hours.reduce((sum, hour) => sum + hour.snow, 0), 2),
        chance: Math.max(...hours.map((hour) => hour.chance)),
        wind: windiest.wind,
        ...(hours.length > 1 ? { windLowest: Math.min(...hours.map((hour) => hour.wind)) } : {}),
        ...(gusts.length > 0 ? { gust: Math.max(...gusts) } : {}),
        ...(windiest.windDirection === undefined ? {} : { windDirection: windiest.windDirection }),
        basis: 'hourly',
    };
}

export interface ForecastInput {
    readonly location: { readonly lat: number; readonly lon: number; readonly timeZone: string };
    /** From the current hour on, to the end of the third day ahead at least: the slots are made of them. */
    readonly hours: readonly HourRecord[];
    /** From today on. */
    readonly days: readonly DayRecord[];
    /** When the service gave them. */
    readonly updated: number;
}

/** The forecast (weather.md §2) as of `now`. */
export function buildForecast({ location, hours, days, updated }: ForecastInput, now: number, system: UnitSystem) : WeatherForecast {
    const { timeZone } = location;
    // The slot in progress counts from now: its hours from the current one.
    const ahead = hours.filter((hour) => hour.time + HOUR > now).map((hour) => hourOf(hour, system));
    const today = localDate(now, timeZone);

    return {
        version: 1,
        location: { ...location },
        units: unitsOf(system),
        updated,
        hourly: ahead.slice(0, HOURS),
        periods: periodBounds(now, timeZone).flatMap((bounds) => {
            const inSlot = ahead.filter((hour) => hour.time >= bounds.start && hour.time < bounds.end);

            return inSlot.length === 0 ? [] : [periodOf(bounds, inSlot)];
        }),
        daily: days.filter((day) => day.date >= today).slice(0, DAYS).map((day) => dayOf(day, system, timeZone)),
    };
}

// ---- Current values (WD-4) -------------------------------------------------------------------------

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const clockAt = (time: number | undefined, timeZone: string) : string | null =>
    time === undefined ? null : new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);

interface CurrentValue {
    readonly label: string;
    readonly gives: (units: WeatherUnits) => ValueInfo;
    readonly read: (record: CurrentRecord, system: UnitSystem, timeZone: string) => unknown;
}

const temperatureValue = (label: string, of: (record: CurrentRecord) => number | undefined) : CurrentValue => ({
    label,
    gives: (units) => ({ kind: 'number', unit: units.temperature }),
    read: (record, system) => {
        const celsius = of(record);

        return celsius === undefined ? null : degreesOf(celsius, system);
    },
});
const windValue = (label: string, of: (record: CurrentRecord) => number | undefined) : CurrentValue => ({
    label,
    gives: (units) => ({ kind: 'number', unit: units.wind }),
    read: (record, system) => {
        const metersPerSecond = of(record);

        return metersPerSecond === undefined ? null : speedOf(metersPerSecond, system);
    },
});
const textValue = (label: string, read: CurrentValue['read']) : CurrentValue => ({ label, gives: () => ({ kind: 'text' }), read });

export const CURRENT_VALUES: Readonly<Record<string, CurrentValue>> = {
    temperature: temperatureValue('Temperature', (record) => record.temperature),
    feelsLike: temperatureValue('Feels like', (record) => record.feelsLike),
    dewPoint: temperatureValue('Dew point', (record) => record.dewPoint),
    humidity: { label: 'Humidity', gives: () => ({ kind: 'number', unit: '%' }), read: (record) => record.humidity ?? null },
    pressure: { label: 'Pressure', gives: () => ({ kind: 'number', unit: 'hPa' }), read: (record) => record.pressure ?? null },
    clouds: { label: 'Clouds', gives: () => ({ kind: 'number', unit: '%' }), read: (record) => record.clouds ?? null },
    uvi: { label: 'UV index', gives: () => ({ kind: 'number' }), read: (record) => record.uvIndex ?? null },
    visibility: { label: 'Visibility', gives: () => ({ kind: 'number', unit: 'km' }), read: (record) => (record.visibility === undefined ? null : round(record.visibility / 1000)) },
    wind: windValue('Wind', (record) => record.wind),
    gust: windValue('Gusts', (record) => record.gust),
    windDirection: { label: 'Wind direction', gives: () => ({ kind: 'number', unit: '°' }), read: (record) => record.windDirection ?? null },
    windFrom: textValue('Wind from', (record) => (record.windDirection === undefined ? null : COMPASS[Math.round(record.windDirection / 45) % 8])),
    rain: { label: 'Rain in the last hour', gives: (units) => ({ kind: 'number', unit: units.rain }), read: (record, system) => amountOf(record.rain, system) },
    snow: { label: 'Snow in the last hour', gives: (units) => ({ kind: 'number', unit: units.rain }), read: (record, system) => amountOf(record.snow, system) },
    condition: textValue('Kind of weather', (record) => record.condition.kind),
    description: textValue('Description', (record) => record.condition.description),
    icon: textValue('Icon', (record) => record.condition.icon),
    sunrise: textValue('Sunrise', (record, _system, timeZone) => clockAt(record.sunrise, timeZone)),
    sunset: textValue('Sunset', (record, _system, timeZone) => clockAt(record.sunset, timeZone)),
};

/** The current conditions by name (`CURRENT_VALUES`), in the units asked. */
export function currentValues(record: CurrentRecord, system: UnitSystem, timeZone: string) : Record<string, unknown> {
    return Object.fromEntries(Object.entries(CURRENT_VALUES).map(([name, value]) => [name, value.read(record, system, timeZone)]));
}

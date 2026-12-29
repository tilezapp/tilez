import { describe, expect, it } from 'vitest';
import type { WeatherCondition, WeatherForecast } from '@tilez/driver-sdk';
import { TileSchema } from '@tilez/model';
import { DEFAULT_SLOTS, MIN_SLOT_HEIGHT, MIN_SLOT_WIDTH, colorAbove, creditTextFor, drawForecast, forecastContent, windRange, forecastLayout, iconNamesOf, periodLabel, slotGrid, type ForecastTile } from '../../../src/tiles/forecast/forecast_tile.ts';
import { TILE_FONT } from '../../../src/view/theme.ts';
import type { IconDefinition } from '../../../src/elements/icon.ts';

// The forecast tile (docs/specs/weather.md §4, issue #19), with a forecast made by hand in the
// contract's form: Brussels, Friday 23 October 2026, 11:30 local time (09:30 UTC).

const TZ = 'Europe/Brussels';
const NOW = Date.parse('2026-10-23T09:30:00Z');
const HOUR = 3_600_000;
const at = (iso: string) : number => Date.parse(iso);
const rain: WeatherCondition = { kind: 'rain', description: 'moderate rain', icon: 'cloud-rain' };
const clouds: WeatherCondition = { kind: 'cloudy', description: 'broken clouds', icon: 'cloud' };
const moon: WeatherCondition = { kind: 'clear', description: 'clear sky', icon: 'moon' };

const FORECAST: WeatherForecast = {
    version: 1,
    location: { lat: 50.85, lon: 4.35, timeZone: TZ },
    units: { temperature: '°C', wind: 'km/h', rain: 'mm' },
    updated: NOW,
    hourly: Array.from({ length: 12 }, (_, index) => ({
        time: at('2026-10-23T08:00:00Z') + index * HOUR,
        temperature: 12 + index * 0.4,
        condition: index % 2 === 0 ? rain : clouds,
        rain: index % 2 === 0 ? 1.25 : 0,
        snow: 0,
        chance: index % 2 === 0 ? 0.9 : 0.1,
        wind: 30,
        windDirection: 180,
    })),
    periods: [
        { start: at('2026-10-23T04:00:00Z'), end: at('2026-10-23T16:00:00Z'), part: 'day', temperature: 13, condition: rain, becomes: clouds, rain: 13, snow: 0, chance: 1, wind: 41, windDirection: 181, basis: 'hourly' },
        { start: at('2026-10-23T16:00:00Z'), end: at('2026-10-24T04:00:00Z'), part: 'night', temperature: 9, condition: moon, rain: 0, snow: 0, chance: 0, wind: 20, basis: 'hourly' },
        { start: at('2026-10-24T04:00:00Z'), end: at('2026-10-24T16:00:00Z'), part: 'day', temperature: 14, condition: clouds, rain: null, snow: null, chance: 0.3, wind: 25, basis: 'daily' },
        { start: at('2026-10-24T16:00:00Z'), end: at('2026-10-25T05:00:00Z'), part: 'night', temperature: 8, condition: rain, rain: null, snow: null, chance: 0.8, wind: 25, basis: 'daily' },
    ],
    daily: ['2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'].map((date, index) => ({
        date,
        time: at(`${date}T22:00:00Z`) - 24 * HOUR,
        min: 8 + index,
        max: 13 + index,
        condition: index === 3 ? clouds : rain,
        rain: index === 3 ? 0 : 12.2,
        snow: 0,
        chance: index === 3 ? 0 : 1,
        wind: 55,
        windDirection: 200,
    })),
};

const tile = (options: Record<string, unknown> = {}) : ForecastTile =>
    TileSchema.parse({ type: 'forecast', label: 'WEATHER', layout: { x: 1, y: 1, width: 24, height: 16 }, options }) as ForecastTile;

describe('forecast tile: what it says (WT-2, WT-4, WT-6)', () => {
    it('shows one horizon: the next days and nights by default; hours from the current one; days from today', () => {
        const whens = (options: Record<string, unknown>) : string[] => forecastContent(tile(options), FORECAST, NOW, 'en').slots.map((slot) => slot.when);

        expect(forecastContent(tile(), FORECAST, NOW, 'en').horizon).toBe('medium');
        expect(whens({})).toEqual(['Today', 'Tonight', 'Sat', 'Sat night']);
        expect(whens({ horizon: 'short' })).toEqual(['11:00', '12:00', '13:00', '14:00', '15:00', '16:00']);
        expect(whens({ horizon: 'long' })).toEqual(['Today', 'Sat 24', 'Sun 25']);
    });

    it('shows the week across the end of a month (the owner, 2026-10-28: 4 of 7 days on the 28th)', () => {
        const days = ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'];
        const endOfMonth = { ...FORECAST, daily: days.map((date) => ({ ...FORECAST.daily[0]!, date, time: at(`${date}T00:00:00+01:00`) })) };
        const whens = forecastContent(tile({ horizon: 'long' }), endOfMonth, Date.parse('2026-10-28T09:30:00Z'), 'en').slots.map((slot) => slot.when);

        expect(whens).toEqual(['Today', 'Thu 29', 'Fri 30', 'Sat 31', 'Sun 1', 'Mon 2', 'Tue 3']);
    });

    it('shows as many slots as asked, at most as many as there are', () => {
        expect(forecastContent(tile({ horizon: 'short', slots: 2 }), FORECAST, NOW, 'en').slots).toHaveLength(2);
        expect(forecastContent(tile({ horizon: 'short', slots: 24 }), FORECAST, NOW, 'en').slots).toHaveLength(11);
        expect(DEFAULT_SLOTS).toEqual({ short: 6, medium: 6, long: 7 });
    });

    it('says the temperature, rain with its chance, and wind with where it blows', () => {
        const hours = forecastContent(tile({ horizon: 'short' }), FORECAST, NOW, 'en').slots;
        const periods = forecastContent(tile(), FORECAST, NOW, 'en').slots;
        const days = forecastContent(tile({ horizon: 'long' }), FORECAST, NOW, 'en').slots;

        // 11:00 is the list's second hour, dry; 12:00 the third, rainy.
        expect(hours[0]).toMatchObject({ temperature: '12°', rain: '0 mm', chance: '10%', isDry: true, wind: '30', windToward: 0 });
        expect(hours[1]).toMatchObject({ temperature: '13°', rain: '1.3 mm', chance: '90%', isDry: false });
        // No "max" or "min": "Today" and "Tonight" say which (the owner, 2026-10-28).
        expect(periods[0]).toMatchObject({ temperature: '13°', conditions: [rain, clouds] });
        expect(periods[0]).not.toHaveProperty('temperatureNote');
        expect(periods[1]).toMatchObject({ temperature: '9°', windToward: undefined });
        // Beyond the hours, a night's rain is unknown.
        expect(periods[3]).toMatchObject({ rain: '–', chance: '80%' });
        expect(days[0]).toMatchObject({ when: 'Today', temperature: '14° / 9°' });
    });

    it('gives the wind as a range for a slot of several hours, the gusts as the high, one value for one reading (#20)', () => {
        expect(windRange(12.4, 4.6, 31.5)).toEqual({ text: '5–32', strongest: 32 });
        expect(windRange(12.4, 4.6, undefined)).toEqual({ text: '5–12', strongest: 12 });
        expect(windRange(12.4, 12.2, undefined)).toEqual({ text: '12', strongest: 12 });
        // One reading (an hour, a day, a slot from the days): its wind alone, also where it has gusts.
        expect(windRange(12.4, undefined, 31.5)).toEqual({ text: '12', strongest: 12 });

        const ranged: WeatherForecast = { ...FORECAST, periods: [{ ...FORECAST.periods[0]!, wind: 18, windLowest: 6, gust: 37.6 }] };
        const content = forecastContent(tile(), ranged, NOW, 'en');
        expect(content.slots[0]).toMatchObject({ wind: '6–38' });
        expect(content.windUnit).toBe('kph');
        expect(forecastContent(tile(), { ...FORECAST, units: { ...FORECAST.units, wind: 'mph' } }, NOW, 'en').windUnit).toBe('mph');
    });

    it('colors rain orange above 5 mm, red above 10; wind orange above 20 kph, red above 40; unless the tile says otherwise (#20)', () => {
        const days = forecastContent(tile({ horizon: 'long' }), FORECAST, NOW, 'en').slots;
        // 12.2 mm and 55 kph; the last day is dry.
        expect(days[0]).toMatchObject({ rainColor: '#ff7070', windColor: '#ff7070' });
        expect(days[2]).toMatchObject({ rainColor: undefined });
        const periods = forecastContent(tile(), FORECAST, NOW, 'en').slots;
        // 13 mm and 41 kph; 6.2 mm (orange) in a slot of its own below.
        expect(periods[0]).toMatchObject({ rainColor: '#ff7070', windColor: '#ff7070' });
        // Exactly 20 is not above 20; rain unknown has no color.
        expect(periods[1]).toMatchObject({ wind: '20', windColor: undefined });
        expect(periods[3]!.rainColor).toBeUndefined();
        // Hours of 30 kph: orange; 1.25 mm: none.
        expect(forecastContent(tile({ horizon: 'short' }), FORECAST, NOW, 'en').slots[1]).toMatchObject({ rainColor: undefined, windColor: '#ffa94d' });
        expect(forecastContent(tile(), { ...FORECAST, periods: [{ ...FORECAST.periods[0]!, rain: 6.2 }] }, NOW, 'en').slots[0]!.rainColor).toBe('#ffa94d');

        const own = tile({ horizon: 'long', rainColors: [], windColors: [{ above: 30, color: '#ffa500' }, { above: 50, color: '#ff0000' }, { above: 40, color: '#ffff00' }] });
        expect(forecastContent(own, FORECAST, NOW, 'en').slots[0]).toMatchObject({ rainColor: undefined, windColor: '#ff0000' });
        expect(colorAbove([{ above: 30, color: '#ffa500' }, { above: 40, color: '#ffff00' }], 35)).toBe('#ffa500');
        expect(colorAbove([{ above: 30, color: '#ffa500' }], 30)).toBeUndefined();
    });

    it('takes the colors it has by itself at the same amounts in inches and mph, and a tile\'s own as they are', () => {
        const imperial = (rainInches: number, windMph: number) : WeatherForecast => ({
            ...FORECAST,
            units: { temperature: '°F', wind: 'mph', rain: 'in' },
            hourly: FORECAST.hourly.map((hour) => ({ ...hour, rain: rainInches, wind: windMph })),
        });
        const colors = (rainInches: number, windMph: number, options: Record<string, unknown> = {}) : unknown[] => {
            const [hour] = forecastContent(tile({ horizon: 'short', ...options }), imperial(rainInches, windMph), NOW, 'en').slots;

            return [hour!.rainColor, hour!.windColor];
        };

        expect(colors(0.2, 12)).toEqual([undefined, undefined]);
        expect(colors(0.3, 13)).toEqual(['#ffa94d', '#ffa94d']);
        expect(colors(0.5, 26)).toEqual(['#ff7070', '#ff7070']);
        expect(colors(0.5, 26, { rainColors: [{ above: 1, color: '#ff0000' }], windColors: [{ above: 20, color: '#ff0000' }] })).toEqual([undefined, '#ff0000']);
    });

    it('leaves out rain and wind as the tile says', () => {
        const content = forecastContent(tile({ horizon: 'short', showRain: false, showWind: false }), FORECAST, NOW, 'en');

        expect(content.slots[0]).toMatchObject({ rain: undefined, wind: undefined });
    });

    it('formats amounts in the device\'s way', () => {
        expect(forecastContent(tile({ horizon: 'short' }), FORECAST, NOW, 'nl-BE').slots[1]!.rain).toBe('1,3 mm');
    });

    it('names periods from now at the place: a night that began yesterday is still tonight', () => {
        expect(periodLabel(at('2026-10-23T04:00:00Z'), 'day', NOW, TZ)).toBe('Today');
        expect(periodLabel(at('2026-10-23T16:00:00Z'), 'night', NOW, TZ)).toBe('Tonight');
        expect(periodLabel(at('2026-10-24T16:00:00Z'), 'night', NOW, TZ)).toBe('Sat night');
        expect(periodLabel(at('2026-10-22T16:00:00Z'), 'night', at('2026-10-23T02:00:00Z'), TZ)).toBe('Tonight');
    });

    it('names every icon it draws, to load them first', () => {
        expect(iconNamesOf(forecastContent(tile(), FORECAST, NOW, 'en'))).toEqual(['cloud', 'cloud-rain', 'moon']);
    });
});

describe('forecast tile: layout (WT-3, WT-7)', () => {
    it('wraps slots onto more rows where that gives larger slots, and shows fewer rather than squeezing them', () => {
        expect(slotGrid(6, 600, 150)).toEqual({ rows: 1, columns: 6, shown: 6 });
        expect(slotGrid(6, 260, 320)).toEqual({ rows: 2, columns: 3, shown: 6 });
        expect(slotGrid(7, 200, 110)).toEqual({ rows: 1, columns: 3, shown: 3 });
        expect(slotGrid(3, 40, 40).shown).toBe(1);
    });

    it('fills the tile with the slots, each at least the least size', () => {
        const content = forecastContent(tile({ horizon: 'short' }), FORECAST, NOW, 'en');
        const wide = forecastLayout(content, 900, 260);
        const narrow = forecastLayout(content, 300, 420);

        expect(wide.slots).toHaveLength(6);
        expect(new Set(wide.slots.map((slot) => slot.top))).toEqual(new Set([0]));
        expect(new Set(narrow.slots.map((slot) => slot.top)).size).toBe(3);
        for (const slot of [...wide.slots, ...narrow.slots]) {
            expect(slot.width).toBeGreaterThanOrEqual(MIN_SLOT_WIDTH - 0.01);
            expect(slot.height).toBeGreaterThanOrEqual(MIN_SLOT_HEIGHT - 0.01);
        }
    });

    it('lays out nothing without slots', () => {
        expect(forecastLayout({ ...forecastContent(tile(), FORECAST, NOW, 'en'), slots: [] }, 400, 300)).toEqual({ slots: [] });
    });
});

/** A 2D context that records the size each text is drawn at, and does nothing else. */
function sizesContext() : { ctx: CanvasRenderingContext2D; sizes: Map<string, number> } {
    const sizes = new Map<string, number>();
    let size = 10;
    const target = {
        set font(value: string) {
            size = Number(/(\d+(?:\.\d+)?)px/.exec(value)?.[1] ?? 10);
        },
        get font() : string {
            return `${size}px test`;
        },
        measureText: (text: string) => ({ actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.length * 0.5 * size, actualBoundingBoxAscent: 0.7 * size, actualBoundingBoxDescent: 0.1 * size, fontBoundingBoxDescent: 0.3 * size, width: text.length * 0.5 * size }),
        fillText: (text: string) => {
            sizes.set(text, size);
        },
        getTransform: () => ({ a: 1 }),
    };
    const ctx = new Proxy(target, {
        get: (object, name: string) => (name in object ? (object as Record<string, unknown>)[name] : () => undefined),
        set: (object, name: string, value: unknown) => {
            if (name === 'font') {
                object.font = value as string;
            }
            return true;
        },
    });

    return { ctx: ctx as unknown as CanvasRenderingContext2D, sizes };
}

describe('forecast tile: drawing', () => {
    it("draws every rain line at one size, the one the longest fits (the Mac's wind and colors results, note 2)", () => {
        const content = forecastContent(tile(), FORECAST, NOW, 'en');
        const { ctx, sizes } = sizesContext();
        drawForecast(ctx, content, forecastLayout(content, 439, 219), () => undefined, TILE_FONT, '#ffffff');

        // The slots where rain is expected: a dry one draws none.
        const rainLines = content.slots.filter((slot) => !slot.isDry).map((slot) => (slot.chance ? `${slot.rain} · ${slot.chance}` : (slot.rain ?? '')));
        const drawn = rainLines.map((line) => sizes.get(line));
        expect(new Set(rainLines).size).toBeGreaterThan(1);
        expect(drawn.every((size) => size !== undefined)).toBe(true);
        expect(new Set(drawn).size).toBe(1);
    });

    it("draws every wind number at one size, the one the widest line fits (the Mac's mark and rain results, note 2)", () => {
        // Winds of different lengths, as in the Mac's tile ("50–98 kph", "1–31", "14"), one too long for its slot.
        const base = forecastContent(tile(), FORECAST, NOW, 'en');
        const content = { ...base, slots: base.slots.map((slot, index) => ({ ...slot, wind: ['100–140', '1–31', '14', '7'][index % 4] })) };
        const { ctx, sizes } = sizesContext();
        drawForecast(ctx, content, forecastLayout(content, 260, 134), () => undefined, TILE_FONT, '#ffffff');

        const drawn = content.slots.map((slot) => sizes.get(slot.wind ?? ''));
        expect(drawn.every((size) => size !== undefined)).toBe(true);
        expect(new Set(drawn).size).toBe(1);
    });

    it("draws one icon as large as each of a pair: one size for the tile's icons (the owner, 2026-10-28)", () => {
        const content = forecastContent(tile(), FORECAST, NOW, 'en');
        // The first period turns (two icons), the second does not.
        expect(content.slots[0]!.conditions).toHaveLength(2);
        expect(content.slots[1]!.conditions).toHaveLength(1);
        const scales: number[] = [];
        const target = {
            scale: (x: number, y: number) => {
                if (x === y) {
                    scales.push(x);
                }
            },
        };
        const ctx = new Proxy(target, { get: (object, name: string) => (name in object ? (object as Record<string, unknown>)[name] : () => undefined), set: () => true }) as unknown as CanvasRenderingContext2D;
        const icon = { iconName: 'cloud', icon: [512, 512, [], '', 'M0 0H512V512Z'] } as const;
        const path2d = (globalThis as { Path2D?: unknown }).Path2D;
        (globalThis as { Path2D?: unknown }).Path2D = class {};
        try {
            drawForecast(ctx, content, forecastLayout(content, 260, 219), () => icon as unknown as IconDefinition, TILE_FONT, '#ffffff');
        } finally {
            (globalThis as { Path2D?: unknown }).Path2D = path2d;
        }

        // Two icons for the first slot, one for each of the others: all the same size.
        expect(scales.length).toBe(content.slots.length + 1);
        expect(new Set(scales.map((scale) => scale.toFixed(6))).size).toBe(1);
    });

    it('draws no rain where none is expected, unless a threshold colors it, and no "max" or "min" (the owner, 2026-10-28)', () => {
        const content = forecastContent(tile(), FORECAST, NOW, 'en');
        const dry = { ...content.slots[0]!, rain: '0 mm', chance: undefined, isDry: true, rainColor: undefined };
        const colored = { ...dry, rain: '0.1 mm', rainColor: '#ff7070' };
        const { ctx, sizes } = sizesContext();
        drawForecast(ctx, { ...content, slots: [dry, colored] }, forecastLayout({ ...content, slots: [dry, colored] }, 300, 219), () => undefined, TILE_FONT, '#ffffff');

        expect(sizes.has('0 mm')).toBe(false);
        expect(sizes.has('0.1 mm')).toBe(true);
        expect(sizes.has(dry.temperature)).toBe(true);
        expect(sizes.has('max')).toBe(false);
        expect(sizes.has('min')).toBe(false);
    });

    it("leaves out rain and wind in a tile lower than a slot's least height, and keeps when, icon and temperature (WT-7, the Mac's one-horizon results, note 1)", () => {
        const content = forecastContent(tile(), FORECAST, NOW, 'en');
        const drawnAt = (height: number) : Map<string, number> => {
            const { ctx, sizes } = sizesContext();
            drawForecast(ctx, content, forecastLayout(content, 439, height), () => undefined, TILE_FONT, '#ffffff');
            return sizes;
        };
        // A slot where rain is expected: a dry one draws none anyway.
        const first = content.slots.find((slot) => !slot.isDry)!;
        const rainLine = first.chance ? `${first.rain} · ${first.chance}` : (first.rain ?? '');

        const low = drawnAt(90);
        expect(low.has(rainLine)).toBe(false);
        expect(low.has(first.wind ?? '')).toBe(false);
        expect(low.has(first.when)).toBe(true);

        const tall = drawnAt(219);
        expect(tall.has(rainLine)).toBe(true);
        expect(tall.has(first.wind ?? '')).toBe(true);
    });
});

describe('the credit', () => {
    const credit = { text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/' };

    it('is whole where it fits, and the site\'s name in a narrow tile', () => {
        expect(creditTextFor(credit, 175, 9)).toBe('Weather data by Open-Meteo.com');
        expect(creditTextFor(credit, 115, 9)).toBe('open-meteo.com');
        expect(creditTextFor(credit, 75, 9)).toBe('open-meteo.com');
    });
});

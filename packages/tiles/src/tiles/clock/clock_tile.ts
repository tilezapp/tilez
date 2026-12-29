import type { TileOf } from '@tilez/model';
import { datePatternHasSeconds, deviceTimeZone, formatDatePattern, isTimeZone, localParts } from '@tilez/util';

/**
 * The `clock` tile (docs/specs/clock-tile.md): what it shows at a moment, worked out apart from
 * drawing it. Digital: the time and the date as texts. Analog: the hands' angles, and the date as
 * a text below the dial.
 */

export type ClockTile = TileOf<'clock'>;

/** Degrees clockwise from twelve o'clock. */
export interface HandAngles {
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
}

export type ClockContent =
    | {
        readonly kind: 'digital';
        /** Undefined where it is not shown. */
        readonly time: string | undefined;
        readonly date: string | undefined;
    }
    | { readonly kind: 'analog'; readonly hands: HandAngles; readonly showSeconds: boolean; readonly date: string | undefined }
    /** What keeps it from showing the time: a time zone this device does not know (CL-6). */
    | { readonly kind: 'problem'; readonly text: string };

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A moment as `Intl` writes it in the locale: the device's own format (CL-3). */
function intlText(time: number, locale: string | undefined, options: Intl.DateTimeFormatOptions) : string {
    const key = `${locale ?? ''}|${JSON.stringify(options)}`;
    let formatter = formatters.get(key);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, options);
        formatters.set(key, formatter);
    }

    return formatter.format(time);
}

/** The time as text: by its pattern, else the locale's short time (hours and minutes, on a 12- or 24-hour clock as it has). */
export function clockTimeText(tile: ClockTile, time: number, locale: string | undefined, timeZone: string) : string {
    const { timeFormat } = tile.options;

    return timeFormat === undefined ? intlText(time, locale, { timeZone, timeStyle: 'short' }) : formatDatePattern(time, timeFormat, { locale, timeZone });
}

/** The date as text: by its pattern, else the day of the week, the day and the month as the locale writes them. */
export function clockDateText(tile: ClockTile, time: number, locale: string | undefined, timeZone: string) : string {
    const { dateFormat } = tile.options;

    return dateFormat === undefined ? intlText(time, locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long' }) : formatDatePattern(time, dateFormat, { locale, timeZone });
}

/** The hands at a moment, in a time zone: each moves on as the smaller one goes round. */
export function handAngles(time: number, timeZone: string) : HandAngles {
    const { hour, minute, second } = localParts(time, timeZone);

    return {
        hour: ((hour % 12) + minute / 60) * 30,
        minute: (minute + second / 60) * 6,
        second: second * 6,
    };
}

/** What the tile shows at `time` (ms since the epoch). */
export function clockContent(tile: ClockTile, time: number, locale: string | undefined) : ClockContent {
    const { face, showTime, showDate, secondsHand } = tile.options;
    const timeZone = tile.options.timeZone ?? deviceTimeZone();

    // The schema refuses a time zone the engine does not know; one engine may know fewer than another.
    if (!isTimeZone(timeZone)) {
        return { kind: 'problem', text: 'Unknown time zone' };
    }

    try {
        const date = showDate ? clockDateText(tile, time, locale, timeZone) : undefined;

        // Without the time, an analog clock is its date, as a digital one is.
        if (face === 'analog' && showTime) {
            return { kind: 'analog', hands: handAngles(time, timeZone), showSeconds: secondsHand, date };
        }

        return { kind: 'digital', time: showTime ? clockTimeText(tile, time, locale, timeZone) : undefined, date };
    } catch (error) {
        // A pattern the schema let through but the formatter refuses: say so in the tile, not break it.
        console.warn(`clock tile ${tile.id}: ${error instanceof Error ? error.message : String(error)}`);

        return { kind: 'problem', text: 'Not a date format' };
    }
}

/** How often what the tile shows changes, in ms: every second where it shows the seconds, else every minute. */
export function clockTickMs(tile: ClockTile) : number {
    const { face, showTime, timeFormat, secondsHand } = tile.options;
    const showsSeconds = showTime && (face === 'analog' ? secondsHand : timeFormat !== undefined && datePatternHasSeconds(timeFormat));

    return showsSeconds ? 1_000 : 60_000;
}

/** The wait from `now` until the next tick: just after the next whole second or minute (time zones are whole minutes apart). */
export function msUntilTick(now: number, tickMs: number) : number {
    return tickMs - (now % tickMs) + 20;
}

/** Shares of the content area's height. */
export const DIGITAL_TIME_HEIGHT = 0.62;
export const DIGITAL_DATE_HEIGHT = 0.28;
export const ANALOG_DATE_HEIGHT = 0.16;
/** Between the time or dial and the date, in parts of the date's height. */
export const DATE_GAP = 0.3;

export interface DialPlace {
    readonly centerX: number;
    readonly centerY: number;
    readonly radius: number;
    /** The date's box below the dial, where it shows a date. */
    readonly date: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | undefined;
}

/** Where the dial goes in an area of `width` × `height`, and the date below it (CL-5): the two centered together. */
export function dialPlace(width: number, height: number, hasDate: boolean) : DialPlace {
    const dateHeight = hasDate ? height * ANALOG_DATE_HEIGHT : 0;
    const gap = dateHeight * DATE_GAP;
    const diameter = Math.max(0, Math.min(width, height - dateHeight - gap));
    const top = (height - diameter - gap - dateHeight) / 2;

    return {
        centerX: width / 2,
        centerY: top + diameter / 2,
        radius: diameter / 2,
        date: hasDate ? { left: 0, top: top + diameter + gap, width, height: dateHeight } : undefined,
    };
}

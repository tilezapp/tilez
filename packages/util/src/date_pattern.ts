import { localParts } from './time_zone.ts';

// Dates and times written by a Unicode date pattern (CLDR, as Intl, Java, Swift and date-fns read
// them): `EEEE d MMMM`, `dd/MM/yyyy`, `HH:mm`, `h:mm a`. A subset: the letters below, text in single
// quotes (`''` for a quote itself), and every other character as it is. Day and month names and the
// AM/PM mark come from `Intl` in the given locale; a moment is shown in a time zone, the device's
// where none is given.
//
// | Letter | Count | Gives |
// |---|---|---|
// | y | 1, 2, 3+ | the year: 2026, 26, 2026 padded to the count |
// | M | 1 to 5 | the month: 1, 01, Nov, November, N (names as in a date) |
// | L | 1 to 5 | the month on its own: as M, its names as on their own (they differ in some languages) |
// | d | 1, 2 | the day of the month: 5, 05 |
// | E | 1 to 5 | the day of the week: Thu (1 to 3), Thursday, T |
// | H | 1, 2 | the hour, 0 to 23 |
// | h | 1, 2 | the hour, 1 to 12 |
// | m | 1, 2 | the minute |
// | s | 1, 2 | the second |
// | a | 1 to 3 | AM or PM |

type DatePatternPart = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'field'; readonly letter: string; readonly count: number };

/** The letters taken, with the most of each. */
const MAX_COUNTS: Readonly<Record<string, number>> = { y: Number.POSITIVE_INFINITY, M: 5, L: 5, d: 2, E: 5, H: 2, h: 2, m: 2, s: 2, a: 3 };

const WIDTHS = ['short', 'short', 'short', 'long', 'narrow'] as const;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The parts of a pattern; throws, saying what is wrong, where it is not one. */
function parsePattern(pattern: string) : DatePatternPart[] {
    const parts: DatePatternPart[] = [];
    let index = 0;

    while (index < pattern.length) {
        const char = pattern[index]!;

        // Two quotes are a quote, also within quoted text; text between quotes is shown as it is.
        if (char === "'" && pattern[index + 1] === "'") {
            parts.push({ kind: 'text', text: "'" });
            index += 2;
            continue;
        }

        if (char === "'") {
            let text = '';
            let end = index + 1;

            while (end < pattern.length && !(pattern[end] === "'" && pattern[end + 1] !== "'")) {
                text += pattern[end];
                end += pattern[end] === "'" ? 2 : 1;
            }

            if (end >= pattern.length) {
                throw new Error('a quote (\') is not closed');
            }

            parts.push({ kind: 'text', text });
            index = end + 1;
            continue;
        }

        if (!/[A-Za-z]/.test(char)) {
            parts.push({ kind: 'text', text: char });
            index++;
            continue;
        }

        let count = 1;
        while (pattern[index + count] === char) {
            count++;
        }

        const maxCount = MAX_COUNTS[char];
        if (maxCount === undefined) {
            throw new Error(`"${char}" is not a letter of a date pattern; put text in single quotes`);
        }
        if (count > maxCount) {
            throw new Error(`"${char.repeat(count)}": at most ${maxCount} "${char}"`);
        }

        parts.push({ kind: 'field', letter: char, count });
        index += count;
    }

    return parts;
}

/** What is wrong with a date pattern, or undefined where it is one. */
export function datePatternProblem(pattern: string) : string | undefined {
    try {
        parsePattern(pattern);

        return undefined;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** Whether a pattern shows the seconds, so that what shows it changes every second. */
export function datePatternHasSeconds(pattern: string) : boolean {
    return parsePattern(pattern).some((part) => part.kind === 'field' && part.letter === 's');
}

/** The device's time zone (an IANA name). */
export function deviceTimeZone() : string {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Whether the engine knows a time zone by this name. */
export function isTimeZone(name: string) : boolean {
    try {
        new Intl.DateTimeFormat('en', { timeZone: name });

        return true;
    } catch {
        // A RangeError: not a time zone it knows.
        return false;
    }
}

function formatterOf(locale: string | undefined, options: Intl.DateTimeFormatOptions) : Intl.DateTimeFormat {
    const key = `${locale ?? ''}|${JSON.stringify(options)}`;
    let formatter = formatters.get(key);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, options);
        formatters.set(key, formatter);
    }

    return formatter;
}

/** One part of a moment as `Intl` writes it in the locale (a month's name within a date, AM or PM). */
function intlPart(time: number, locale: string | undefined, options: Intl.DateTimeFormatOptions, type: Intl.DateTimeFormatPartTypes) : string {
    return formatterOf(locale, options).formatToParts(time).find((part) => part.type === type)?.value ?? '';
}

const pad = (value: number, length: number) : string => String(value).padStart(length, '0');

export interface DatePatternOptions {
    /** BCP 47; the engine's default where left out. */
    readonly locale?: string | undefined;
    /** An IANA name; the device's where left out. */
    readonly timeZone?: string | undefined;
}

/** A moment (ms since the epoch) written by a date pattern. Throws where the pattern is not one, or the time zone unknown. */
export function formatDatePattern(time: number, pattern: string, { locale, timeZone = deviceTimeZone() }: DatePatternOptions = {}) : string {
    const local = localParts(time, timeZone);
    const texts = parsePattern(pattern).map((part) => {
        if (part.kind === 'text') {
            return part.text;
        }

        const { letter, count } = part;
        const width = WIDTHS[count - 1] ?? 'long';

        switch (letter) {
            case 'y':
                return count === 2 ? pad(local.year % 100, 2) : pad(local.year, count);

            case 'M':
            case 'L':
                if (count <= 2) {
                    return pad(local.month, count);
                }

                // Within a date a month's name can take another form than on its own (Polish, Russian).
                return letter === 'M'
                    ? intlPart(time, locale, { timeZone, day: 'numeric', month: width }, 'month')
                    : intlPart(time, locale, { timeZone, month: width }, 'month');

            case 'd':
                return pad(local.day, count);

            case 'E':
                return intlPart(time, locale, { timeZone, weekday: width }, 'weekday');

            case 'H':
                return pad(local.hour, count);

            case 'h':
                return pad(local.hour % 12 || 12, count);

            case 'm':
                return pad(local.minute, count);

            case 's':
                return pad(local.second, count);

            default:
                return intlPart(time, locale, { timeZone, hour: 'numeric', hourCycle: 'h12' }, 'dayPeriod');
        }
    });

    return texts.join('');
}

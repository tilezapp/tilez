import { intervalFitting } from '@tilez/util';
import { parseDuration } from '@tilez/iridium-ts';
import { HISTORY_FUNCTIONS, type HistoryFunction, type HistoryRead, type Keep } from './history.ts';

// A device's question to the hub's history (docs/specs/data-logging.md DL-21, DL-22), as the Tilez
// Hub history driver and a sparkline from the hub ask it: a logged value by its signature, and as
// InfluxDB's "Measurement and field" takes it, a period, a grouping and a function. Without a period,
// the value's latest. A period without a grouping gives every value kept, unless there are more than
// an answer has room for: then one per interval of the shortest round one that fits (5 minutes over
// 7 days), never a fixed hour (the owner, 2026-11-14). What every value is no longer kept of comes
// from the hourly rollup.

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_PERIOD_MS = 10 * 365 * DAY_MS;
/** The most points one answer has. */
const MAX_POINTS = 5000;

export interface HistoryQuestion {
    signature: string;
    /** What to read of the history; undefined: the latest value. */
    read?: HistoryRead;
}

function durationOf(text: string, what: string) : number | string {
    try {
        return parseDuration(text, what);
    } catch {
        return `${what} is a duration such as 15m, 24h or 7d.`;
    }
}

/** The question in a request's query (`value`, `period`, `grouping`, `func`), or why it is not one. */
export function parseHistoryQuestion(params: URLSearchParams, now: number, keep: Keep) : HistoryQuestion | string {
    const signature = params.get('value') ?? '';
    const period = params.get('period') ?? '';
    const grouping = params.get('grouping') ?? '';
    const func = params.get('func') ?? '';

    if (signature === '') {
        return 'Say which value ("value", its signature).';
    }

    if (func !== '' && !(HISTORY_FUNCTIONS as readonly string[]).includes(func)) {
        return `"func" is one of ${HISTORY_FUNCTIONS.join(', ')}.`;
    }

    if (period === '') {
        return { signature };
    }

    const periodMs = durationOf(period, 'The period');

    if (typeof periodMs === 'string') {
        return periodMs;
    }

    if (periodMs > MAX_PERIOD_MS) {
        return 'The period is at most 10 years.';
    }

    const from = now - periodMs;
    // Every value is kept for `rawDays`; before that, only the hourly averages.
    const isBeyondRaw = from < now - keep.rawDays * DAY_MS;
    let groupingText = grouping === '' ? undefined : grouping;

    if (groupingText !== undefined) {
        const groupingMs = durationOf(groupingText, 'The grouping');

        if (typeof groupingMs === 'string') {
            return groupingMs;
        }

        if (groupingMs < MINUTE_MS || periodMs / groupingMs > MAX_POINTS) {
            return `The grouping is a minute at least, and gives at most ${MAX_POINTS} values over the period.`;
        }
    } else if (func === '' && isBeyondRaw) {
        groupingText = '1h';
    }

    const groupingMs = groupingText === undefined ? 0 : parseDuration(groupingText);
    const source = isBeyondRaw && groupingMs >= 60 * MINUTE_MS ? 'rollup' : 'raw';
    // Every value kept, unless there are more than an answer has room for: then grouped to fit.
    const isEveryValue = groupingText === undefined && func === '';

    return {
        signature,
        read: {
            from,
            to: now,
            ...(groupingText !== undefined ? { grouping: groupingText } : {}),
            ...(func !== '' ? { func: func as HistoryFunction } : {}),
            ...(isEveryValue ? { atMost: MAX_POINTS, otherwise: intervalFitting(periodMs, MAX_POINTS) } : {}),
            source,
        },
    };
}

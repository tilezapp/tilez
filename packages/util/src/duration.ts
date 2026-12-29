// Durations as people write them for a history: a period such as 24h or 7d, an interval to group by
// such as 5m. The units are those of the hub's history and InfluxDB: s, m, h, d, w.

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** The intervals a history is grouped by when none is given, shortest first. */
const ROUND_INTERVALS = ['1m', '2m', '5m', '10m', '15m', '30m', '1h', '2h', '3h', '6h', '12h', '1d'] as const;
const LONGEST_INTERVAL = '1w';

/** A duration such as 15m, 24h or 7d in milliseconds, or undefined when it is not one. */
export function parseDuration(text: string) : number | undefined {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d|w)\s*$/.exec(text);
    const unitMs = match ? UNIT_MS[match[2] ?? ''] : undefined;

    if (!match || unitMs === undefined) {
        return undefined;
    }

    const ms = Number(match[1]) * unitMs;

    return ms > 0 ? ms : undefined;
}

const UNIT_WORDS: readonly (readonly [string, string])[] = [['w', 'week'], ['d', 'day'], ['h', 'hour'], ['m', 'minute'], ['s', 'second']];

/** A duration in words, in the largest unit that it is a whole number of: "10 minutes", "1 hour", "90 seconds". */
export function describeDuration(ms: number) : string {
    const [unit, word] = UNIT_WORDS.find(([each]) => ms % (UNIT_MS[each] ?? 1) === 0) ?? ['s', 'second'];
    const count = Math.round((ms / (UNIT_MS[unit] ?? 1)) * 10) / 10;

    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The shortest round interval (a minute, 5 minutes, an hour, a day, …) that splits a period into no
 * more than `atMost` parts; the longest one, a week, when none does.
 */
export function intervalFitting(periodMs: number, atMost: number) : string {
    for (const interval of ROUND_INTERVALS) {
        if (periodMs / (parseDuration(interval) ?? 1) <= atMost) {
            return interval;
        }
    }

    return LONGEST_INTERVAL;
}

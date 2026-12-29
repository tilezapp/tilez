import { formatTagSet, normalizeTags, type TimeSeriesDB } from '@tilez/iridium-ts';

// The hub's history (docs/specs/data-logging.md DL-17, DL-18), in iridium-ts: a series per logged
// value, all under one metric (`tilez`), each known by its tags: its connection and its source's
// options (`connection=Hubitat`, `device=7`, `attribute=temperature`), as InfluxDB's points will be
// (the owner, 2026-11-14: the same format in both). What changes them (a connection renamed, a
// value's options) starts a new series; the old one is left as it is (the owner).
// A value is kept when it changes,
// and at least every 5 minutes while it does not (DL-7). Values are gathered in memory and written
// once a minute in one transaction, easy on a Raspberry Pi's SD card; at most a minute of them is lost
// when the hub stops. The rollup is made every few minutes, with the retention.

/** A value that does not change is still kept this often, so that a gap means it was not read (DL-7). */
export const KEEP_UNCHANGED_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

export interface HistoryOptions {
    now?: () => number;
    /** The points of each write, as they were kept: for InfluxDB (DL-19). */
    onWrite?: (points: readonly { tags: SeriesTags; value: number; ts: number }[]) => void;
}

/** How long the history keeps every value, and the hourly rollup (DL-17). */
export interface Keep {
    rawDays: number;
    rollupDays: number;
}

/** A series' tags: texts by name. */
export type SeriesTags = Readonly<Record<string, string>>;

/** The one metric of the hub's history: values are told apart by their tags. */
export const HISTORY_METRIC = 'tilez';

/** A series' tags as iridium-ts writes them (keys sorted, escaped): the key a series is known by. */
const tagSetOf = (tags: SeriesTags) : string => formatTagSet(normalizeTags(tags));

export const HISTORY_FUNCTIONS = ['last', 'mean', 'min', 'max', 'sum'] as const;
export type HistoryFunction = (typeof HISTORY_FUNCTIONS)[number];

/** What is read of a series' history. */
export interface HistoryRead {
    from: number;
    to: number;
    /** One value per interval (`5m`, `1h`), a gap taking the one before; left out: every value kept, or one over the period with `func`. */
    grouping?: string;
    /** Of each interval (the mean when left out), or over the period without a grouping. */
    func?: HistoryFunction;
    /** `rollup`: the hourly averages, for what every value is no longer kept of. */
    source: 'raw' | 'rollup';
    /** Every value kept, as long as there are no more than `atMost`; else grouped by `otherwise` (the mean). */
    atMost?: number;
    otherwise?: string;
}

export interface History {
    /** A value of the series with these tags read at `at`; kept if it changed, or after `KEEP_UNCHANGED_MS` (DL-7). */
    record(tags: SeriesTags, value: number, at: number) : void;
    /** Writes what was gathered; returns how many points. */
    flush() : number;
    /** Writes what was gathered, makes the rollup of the last two hours, and drops what is older than `keep`. */
    maintain(keep: Keep) : void;
    /** The last value kept of a series, from memory or the file. */
    latest(tags: SeriesTags) : { value: number; at: number } | undefined;
    /** A series' history (DL-21, DL-22): every value kept, one value per interval, or one over the period. */
    read(tags: SeriesTags, query: HistoryRead) : { at: number; value: number }[];
    /** Writes what was gathered and closes the file. */
    close() : void;
}

export function createHistory(db: TimeSeriesDB, options: HistoryOptions = {}) : History {
    const now = options.now ?? (() => Date.now());
    const lastKept = new Map<string, { value: number; at: number }>();
    let pending: { metric: string; tags: SeriesTags; ts: number; value: number }[] = [];

    function latest(tags: SeriesTags) : { value: number; at: number } | undefined {
        const key = tagSetOf(tags);
        const known = lastKept.get(key);

        if (known) {
            return known;
        }

        // The series with exactly these tags: a filter also finds those with more.
        const found = db.latest({ metric: HISTORY_METRIC, where: tags }).find((point) => point.tagSet === key);

        if (!found) {
            return undefined;
        }

        const point = { value: found.value, at: found.ts };

        lastKept.set(key, point);

        return point;
    }

    function flush() : number {
        if (pending.length === 0) {
            return 0;
        }

        const points = pending;

        pending = [];
        db.write(points);
        options.onWrite?.(points);

        return points.length;
    }

    return {
        record(tags, value, at) {
            const last = latest(tags);

            if (last && last.value === value && at - last.at < KEEP_UNCHANGED_MS) {
                return;
            }

            lastKept.set(tagSetOf(tags), { value, at });
            pending.push({ metric: HISTORY_METRIC, tags, ts: at, value });
        },

        flush,

        maintain(keep) {
            const at = now();

            flush();
            db.rollup({ from: at - 2 * 3_600_000 });
            db.applyRetention({ rawBefore: at - keep.rawDays * DAY_MS, rollupBefore: at - keep.rollupDays * DAY_MS });
        },

        latest,

        read(tags, query) {
            const key = tagSetOf(tags);
            const selector = { metric: HISTORY_METRIC, where: tags, from: query.from, to: query.to, source: query.source };

            if (query.grouping !== undefined) {
                const func = query.func ?? 'mean';
                const buckets = db.window({ ...selector, bucket: query.grouping, fill: 'previous' }).find((series) => series.tagSet === key)?.buckets ?? [];

                return buckets.flatMap((bucket) => (bucket[func] === null ? [] : [{ at: bucket.bucket, value: bucket[func] }]));
            }

            if (query.func !== undefined) {
                const found = db.aggregate(selector).find((series) => series.tagSet === key);

                return found && found.count > 0 ? [{ at: found.lastTs, value: found[query.func] }] : [];
            }

            if (query.atMost !== undefined && query.otherwise !== undefined) {
                const count = db.aggregate(selector).find((series) => series.tagSet === key)?.count ?? 0;

                if (count > query.atMost) {
                    const { atMost: _atMost, otherwise, ...grouped } = query;

                    return this.read(tags, { ...grouped, grouping: otherwise });
                }
            }

            // Every value kept, those of the last minute still in memory included.
            const kept = (db.raw({ metric: HISTORY_METRIC, where: tags, from: query.from, to: query.to }).find((series) => series.tagSet === key)?.points ?? []).map((point) => ({ at: point.ts, value: point.value }));
            const waiting = pending.filter((point) => point.ts >= query.from && point.ts <= query.to && tagSetOf(point.tags) === key).map((point) => ({ at: point.ts, value: point.value }));

            return [...kept, ...waiting];
        },

        close() {
            flush();
            db.close();
        },
    };
}

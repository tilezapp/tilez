import { TimeSeriesDB } from '@tilez/iridium-ts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHistory, HISTORY_METRIC, KEEP_UNCHANGED_MS, type History } from '../../src/logging/history.ts';

const T0 = Date.parse('2026-11-13T10:00:00Z');
const DAY = 86_400_000;
const TAGS = { connection: 'Hubitat', device: '7', attribute: 'temperature' };

describe("the hub's history (data-logging DL-7, DL-17, DL-18)", () => {
    let db: TimeSeriesDB;
    let now: number;
    let history: History;

    beforeEach(() => {
        db = new TimeSeriesDB(':memory:');
        now = T0;
        history = createHistory(db, { now: () => now });
    });

    afterEach(() => {
        history.close();
    });

    /** The points of the temperature, whatever its connection is called now. */
    const points = () : [number, number][] =>
        (db.raw({ metric: HISTORY_METRIC, where: { attribute: 'temperature' }, from: 0, to: T0 + 400 * DAY })[0]?.points ?? []).map((point) => [point.ts - T0, point.value]);

    it('keeps a value when it changes, and at least every 5 minutes while it does not', () => {
        for (const [at, value] of [[0, 20], [30_000, 20], [60_000, 21], [90_000, 21], [60_000 + KEEP_UNCHANGED_MS, 21]] as const) {
            history.record(TAGS, value, T0 + at);
        }

        expect(points()).toEqual([]);
        expect(history.flush()).toBe(3);
        expect(points()).toEqual([[0, 20], [60_000, 21], [60_000 + KEEP_UNCHANGED_MS, 21]]);
    });

    it('knows the last value kept after a restart, from the file', () => {
        history.record(TAGS, 20, T0);
        history.flush();

        const again = createHistory(db, { now: () => now });

        expect(again.latest(TAGS)).toEqual({ value: 20, at: T0 });
        again.record(TAGS, 20, T0 + 60_000);
        expect(again.flush()).toBe(0);
    });

    it('rolls up and drops what is older than it keeps', () => {
        history.record(TAGS, 20, T0 - 40 * DAY);
        history.record(TAGS, 22, T0 - 10 * 60_000);
        history.record(TAGS, 24, T0 - 5 * 60_000);
        now = T0;
        history.maintain({ rawDays: 30, rollupDays: 730 });

        expect(points()).toEqual([[-10 * 60_000, 22], [-5 * 60_000, 24]]);

        const hourly = db.window({ metric: HISTORY_METRIC, where: TAGS, from: T0 - 3_600_000, to: T0, bucket: '1h', source: 'rollup' })[0]?.buckets ?? [];

        expect(hourly.map((bucket) => bucket.mean)).toEqual([23]);
    });

    it('reads every value kept, those still in memory too, one per interval, or one over the period', () => {
        for (const [minute, value] of [[0, 20], [10, 22], [20, 24], [70, 30]] as const) {
            history.record(TAGS, value, T0 + minute * 60_000);
        }

        history.flush();
        history.record(TAGS, 31, T0 + 80 * 60_000);

        const all = { from: T0, to: T0 + 2 * 3_600_000, source: 'raw' as const };

        expect(history.read(TAGS, all).map((point) => point.value)).toEqual([20, 22, 24, 30, 31]);
        expect(history.read(TAGS, { ...all, grouping: '1h' })).toEqual([{ at: T0, value: 22 }, { at: T0 + 3_600_000, value: 30 }]);
        expect(history.read(TAGS, { ...all, grouping: '1h', func: 'max' }).map((point) => point.value)).toEqual([24, 30]);
        expect(history.read(TAGS, { ...all, func: 'min' })).toEqual([{ at: T0 + 70 * 60_000, value: 20 }]);
        expect(history.read({ ...TAGS, attribute: 'humidity' }, all)).toEqual([]);
    });

    it('reads every value kept, grouped where there are more than it may give', () => {
        for (const [minute, value] of [[0, 20], [10, 22], [20, 24], [70, 30]] as const) {
            history.record(TAGS, value, T0 + minute * 60_000);
        }

        history.flush();

        const all = { from: T0, to: T0 + 2 * 3_600_000, source: 'raw' as const, otherwise: '1h' };

        expect(history.read(TAGS, { ...all, atMost: 4 })).toHaveLength(4);
        expect(history.read(TAGS, { ...all, atMost: 3 })).toEqual([{ at: T0, value: 22 }, { at: T0 + 3_600_000, value: 30 }]);
    });

    it('knows a series by exactly its own tags', () => {
        history.record(TAGS, 20, T0);
        history.record({ ...TAGS, attribute: 'humidity' }, 48, T0);
        history.flush();

        const again = createHistory(db, { now: () => now });

        expect(db.findSeries({ where: { attribute: 'temperature' } }).map((series) => [series.metric, series.tags])).toEqual([[HISTORY_METRIC, TAGS]]);
        expect(again.latest({ ...TAGS, attribute: 'humidity' })).toEqual({ value: 48, at: T0 });
        expect(again.latest({ connection: 'Hubitat', device: '7' })).toBeUndefined();
    });
});

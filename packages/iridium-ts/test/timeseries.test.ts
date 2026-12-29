import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TimeSeriesDB, parseDuration, parseTagSet } from '../src/index.ts';
import { DAY, HOUR, T0, expectClose } from './support/fixtures.ts';

const MIN = 60_000;

describe('TimeSeriesDB', () => {
  let db: TimeSeriesDB;
  beforeEach(() => {
    db = new TimeSeriesDB();
  });
  afterEach(() => db.close());

  /** Writes `values` to one series, one point per `step` ms starting at `start`. */
  const series = (metric: string, tags: Record<string, string>, values: number[], start = T0, step = 10 * MIN) =>
    db.write(values.map((value, i) => ({ metric, tags, ts: start + i * step, value })));

  describe('writing', () => {
    it('identifies a series by metric + tags, regardless of tag order and value type', () => {
      const a = db.seriesId('cpu', { host: 'web-1', core: 0, hot: true });
      const b = db.seriesId('cpu', { hot: 'true', core: '0', host: 'web-1' });
      expect(a).toBe(b);
      expect(db.seriesId('cpu', { host: 'web-2' })).not.toBe(a);
      expect(db.seriesId('cpu')).not.toBe(a);
      expect(db.findSeries({ seriesId: a })[0]).toEqual({ seriesId: a, metric: 'cpu', tagSet: 'core=0,host=web-1,hot=true', tags: { core: '0', host: 'web-1', hot: 'true' } });
    });

    it('escapes separators in the tag set so tags always round-trip', () => {
      const tags = { 'a=b': 'x,y', path: 'C:\\temp', eq: '=' };
      const id = db.seriesId('m', tags);
      const info = db.findSeries({ seriesId: id })[0]!;
      expect(info.tags).toEqual(tags);
      expect(parseTagSet(info.tagSet)).toEqual(tags);
      expect(db.findSeries({ where: { 'a=b': 'x,y' } }).map((s) => s.seriesId)).toEqual([id]);
    });

    it('overwrites a point written twice and accepts Dates and tuples', () => {
      db.write({ metric: 'm', ts: new Date(T0), value: 1 });
      db.write({ metric: 'm', ts: T0, value: 2 });
      const id = db.seriesId('m');
      expect(db.writeSeries(id, [[T0 + 1, 3], { ts: new Date(T0 + 2), value: 4 }])).toBe(2);
      expect(db.raw({ metric: 'm', from: T0, to: T0 + 10 })[0]!.points).toEqual([
        { ts: T0, value: 2 },
        { ts: T0 + 1, value: 3 },
        { ts: T0 + 2, value: 4 },
      ]);
    });

    it('rejects invalid input', () => {
      expect(() => db.write({ metric: '', ts: T0, value: 1 })).toThrow(/metric/);
      expect(() => db.write({ metric: 'm', ts: 1.5, value: 1 })).toThrow(/ts/);
      expect(() => db.write({ metric: 'm', ts: new Date('nope'), value: 1 })).toThrow(/ts/);
      expect(() => db.write({ metric: 'm', ts: T0, value: NaN })).toThrow(/value/);
      expect(() => db.write({ metric: 'm', tags: { '': 'x' }, ts: T0, value: 1 })).toThrow(/tag key/);
      expect(() => db.write({ metric: 'm', tags: { k: {} as never }, ts: T0, value: 1 })).toThrow(/tag 'k'/);
    });

    it('writes a batch atomically and forgets series created by a failed batch', () => {
      expect(() =>
        db.write([
          { metric: 'new', tags: { a: '1' }, ts: T0, value: 1 },
          { metric: 'new', tags: { a: '1' }, ts: T0 + 1, value: Infinity },
        ]),
      ).toThrow(/value/);
      expect(db.findSeries()).toEqual([]);
      // The rolled-back series id must not be reused from the cache.
      expect(db.write({ metric: 'new', tags: { a: '1' }, ts: T0, value: 1 })).toBe(1);
      expect(db.latest({ metric: 'new' })[0]!.value).toBe(1);
    });

    it('rolls back the series cache with transaction()', () => {
      expect(() =>
        db.transaction(() => {
          db.write({ metric: 'tx', ts: T0, value: 1 });
          throw new Error('abort');
        }),
      ).toThrow('abort');
      expect(db.findSeries()).toEqual([]);
      expect(db.write({ metric: 'tx', ts: T0, value: 1 })).toBe(1);
    });

    it('nests transactions: an inner rollback keeps the outer work', () => {
      db.transaction(() => {
        db.write({ metric: 'outer', ts: T0, value: 1 });
        expect(() =>
          db.transaction(() => {
            db.write({ metric: 'inner', ts: T0, value: 2 });
            throw new Error('inner');
          }),
        ).toThrow('inner');
        db.write({ metric: 'outer', ts: T0 + 1, value: 3 });
      });
      expect(db.findSeries().map((s) => s.metric)).toEqual(['outer']);
      expect(db.aggregate({ metric: 'outer', from: T0, to: T0 + 2 })[0]!.count).toBe(2);
      // The inner series was rolled back, so it must be recreated, not taken from the cache.
      expect(db.write({ metric: 'inner', ts: T0, value: 2 })).toBe(1);
    });

    it('rejects async transaction functions', () => {
      expect(() => db.transaction(async () => db.write({ metric: 'a', ts: T0, value: 1 }))).toThrow(/synchronous/);
      expect(db.findSeries()).toEqual([]);
    });
  });

  describe('tag filters', () => {
    let ids: Record<string, number>;
    beforeEach(() => {
      ids = {
        k1: db.seriesId('t', { room: 'kitchen', sensor: 's1' }),
        k2: db.seriesId('t', { room: 'kitchen', sensor: 's2', battery: 'low' }),
        l: db.seriesId('t', { room: 'living', sensor: 's3' }),
        g: db.seriesId('t', { room: 'garage' }),
        none: db.seriesId('t'),
        other: db.seriesId('h', { room: 'kitchen' }),
      };
    });
    const find = (sel: Parameters<TimeSeriesDB['findSeries']>[0]) =>
      db.findSeries(sel).map((s) => Object.keys(ids).find((k) => ids[k] === s.seriesId)).sort();

    it('supports equality, IN, NOT, NOT IN, absent and exists', () => {
      expect(find({ metric: 't', where: { room: 'kitchen' } })).toEqual(['k1', 'k2']);
      expect(find({ metric: 't', where: { room: ['kitchen', 'living'] } })).toEqual(['k1', 'k2', 'l']);
      expect(find({ metric: 't', where: { room: { ne: 'kitchen' } } })).toEqual(['g', 'l', 'none']);
      expect(find({ metric: 't', where: { room: { notIn: ['kitchen', 'garage'] } } })).toEqual(['l', 'none']);
      expect(find({ metric: 't', where: { sensor: null } })).toEqual(['g', 'none']);
      expect(find({ metric: 't', where: { sensor: { exists: true }, battery: { exists: false } } })).toEqual(['k1', 'l']);
      expect(find({ metric: 't', where: { room: { in: ['kitchen', 'garage'], ne: 'garage' }, sensor: 's2' } })).toEqual(['k2']);
      expect(find({ metric: 't', where: { room: [] } })).toEqual([]);
      expect(find({ where: { room: 'kitchen' } })).toEqual(['k1', 'k2', 'other']);
    });

    it('selects by series id(s)', () => {
      expect(find({ seriesId: [ids.k1!, ids.other!] })).toEqual(['k1', 'other']);
      expect(find({ seriesId: [ids.k1!, ids.other!], metric: 'h' })).toEqual(['other']);
      expect(find({ seriesId: [] })).toEqual([]);
    });

    it('rejects unknown conditions', () => {
      expect(() => db.findSeries({ where: { room: { like: 'k%' } as never } })).toThrow(/unknown condition/);
    });
  });

  describe('queries', () => {
    beforeEach(() => {
      // kitchen: 1..12 every 10 minutes from T0 (2 hours); living: 100..105 every 20 minutes
      series('temp', { room: 'kitchen' }, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      series('temp', { room: 'living' }, [100, 101, 102, 103, 104, 105], T0, 20 * MIN);
    });

    it('raw: half-open range, order and value filter', () => {
      const r = db.raw({ metric: 'temp', where: { room: 'kitchen' }, from: T0 + 10 * MIN, to: T0 + 40 * MIN });
      expect(r[0]!.points.map((p) => p.value)).toEqual([2, 3, 4]);
      const desc = db.raw({ metric: 'temp', where: { room: 'kitchen' }, from: T0, to: T0 + HOUR, order: 'desc', value: { gte: 3, lt: 6 } });
      expect(desc[0]!.points.map((p) => p.value)).toEqual([5, 4, 3]);
    });

    it('aggregate and aggregateBy', () => {
      const [kitchen] = db.aggregate({ metric: 'temp', where: { room: 'kitchen' }, from: T0, to: T0 + DAY });
      expect(kitchen).toMatchObject({ count: 12, sum: 78, mean: 6.5, min: 1, max: 12, first: 1, last: 12, firstTs: T0, lastTs: T0 + 110 * MIN });

      db.write({ metric: 'temp', tags: { room: 'kitchen', floor: '0' }, ts: T0, value: 50 });
      db.write({ metric: 'temp', tags: { room: 'living', floor: '0' }, ts: T0, value: 60 });
      const byFloorRoom = db.aggregateBy({ metric: 'temp', groupBy: ['floor', 'room'], from: T0, to: T0 + DAY });
      expect(byFloorRoom.map((g) => [g.group, g.count, g.mean])).toEqual([
        [{ floor: '0', room: 'kitchen' }, 1, 50],
        [{ floor: '0', room: 'living' }, 1, 60],
      ]);
      const byRoom = db.aggregateBy({ metric: 'temp', groupBy: 'room', from: T0, to: T0 + DAY });
      expect(byRoom.map((g) => [g.group.room, g.count, g.max])).toEqual([
        ['kitchen', 13, 50],
        ['living', 7, 105],
      ]);
    });

    it('window: buckets per series', () => {
      const [k, l] = db.window({ metric: 'temp', from: T0, to: T0 + 2 * HOUR, bucket: '1h' });
      expect(k!.tags).toEqual({ room: 'kitchen' });
      expect(k!.buckets.map((b) => [b.bucket, b.count, b.mean, b.first, b.last])).toEqual([
        [T0, 6, 3.5, 1, 6],
        [T0 + HOUR, 6, 9.5, 7, 12],
      ]);
      expect(l!.buckets.map((b) => b.mean)).toEqual([101, 104]);
    });

    it('window: gap filling, including series without data in the range', () => {
      db.seriesId('temp', { room: 'attic' }); // no points
      const q = { metric: 'temp', from: T0 + HOUR, to: T0 + 4 * HOUR, bucket: '1h' } as const;
      const res = db.window({ ...q, fill: -1 });
      expect(res.map((s) => s.tags.room)).toEqual(['attic', 'kitchen', 'living']);
      expect(res[0]!.buckets.map((b) => [b.count, b.mean])).toEqual([
        [0, -1],
        [0, -1],
        [0, -1],
      ]);
      const prev = db.window({ ...q, fill: 'previous', where: { room: 'kitchen' } })[0]!.buckets;
      expect(prev.map((b) => [b.bucket, b.count, b.mean, b.firstTs])).toEqual([
        [T0 + HOUR, 6, 9.5, T0 + HOUR],
        [T0 + 2 * HOUR, 0, 9.5, null],
        [T0 + 3 * HOUR, 0, 9.5, null],
      ]);
      expect(db.window({ ...q, fill: 'none', where: { room: 'attic' } })).toEqual([]);
      expect(() => db.window({ ...q, bucket: 1, to: T0 + DAY, fill: 'null' })).toThrow(/buckets/);
      expect(() => db.window({ ...q, fill: 'nope' as never })).toThrow(/fill/);
    });

    it('windowBy: groups across series, with fill', () => {
      db.write({ metric: 'temp', tags: { room: 'kitchen', sensor: 'b' }, ts: T0, value: 100 });
      const res = db.windowBy({ metric: 'temp', groupBy: 'room', from: T0, to: T0 + 3 * HOUR, bucket: '1h', fill: 'null' });
      expect(res.map((g) => [g.group.room, g.buckets.map((b) => b.count)])).toEqual([
        ['kitchen', [7, 6, 0]],
        ['living', [3, 3, 0]],
      ]);
      expect(res[0]!.buckets[0]!.max).toBe(100);
    });

    it('latest, optionally before a time', () => {
      expect(db.latest({ metric: 'temp' }).map((r) => [r.tags.room, r.value])).toEqual([
        ['kitchen', 12],
        ['living', 105],
      ]);
      expect(db.latest({ where: { room: 'kitchen' }, before: T0 + 30 * MIN })[0]).toMatchObject({ ts: T0 + 20 * MIN, value: 3 });
      expect(db.latest({ metric: 'nothing' })).toEqual([]);
    });

    it('top: ranks series by an aggregate', () => {
      const q = { metric: 'temp', from: T0, to: T0 + DAY, limit: 1 };
      expect(db.top({ ...q, by: 'mean' })[0]!.tags.room).toBe('living');
      expect(db.top({ ...q, by: 'count' })[0]!.tags.room).toBe('kitchen');
      expect(db.top({ ...q, by: 'max', order: 'asc' })[0]!.tags.room).toBe('kitchen');
      expect(() => db.top({ ...q, by: 'value' as never })).toThrow(/by/);
    });

    it('moving: trailing window includes points before `from`', () => {
      const [k] = db.moving({ metric: 'temp', where: { room: 'kitchen' }, from: T0 + 30 * MIN, to: T0 + 50 * MIN, window: '20m' });
      expect(k!.points).toEqual([
        { ts: T0 + 30 * MIN, value: 4, count: 3, mean: 3, min: 2, max: 4 },
        { ts: T0 + 40 * MIN, value: 5, count: 3, mean: 4, min: 3, max: 5 },
      ]);
    });

    it('delta: counter increase per bucket, with or without reset handling', () => {
      series('kwh', {}, [10, 20, 30, 5, 15], T0, HOUR);
      const q = { metric: 'kwh', from: T0, to: T0 + DAY, bucket: '1h' };
      expect(db.delta(q)[0]!.buckets.map((b) => b.delta)).toEqual([null, 10, 10, 5, 10]);
      expect(db.delta({ ...q, counterReset: false })[0]!.buckets.map((b) => b.delta)).toEqual([null, 10, 10, -25, 10]);
      expect(db.delta(q)[0]!.buckets[1]!.rate).toBeCloseTo(10 / 3600);
    });
  });

  describe('integral', () => {
    // v(t) = t for 0..40 min, 40 for 40..80, 120 - t for 80..120 (t in minutes).
    const knots = () =>
      db.write([0, 40, 80, 120].map((m, i) => ({ metric: 'power', ts: T0 + m * MIN, value: [0, 40, 40, 0][i]! })));
    const q = { metric: 'power', from: T0, to: T0 + 3 * HOUR, bucket: '1h', unit: '1m' };
    const rows = (r: ReturnType<TimeSeriesDB['integral']>) => r[0]!.buckets.map((b) => [b.bucket, Number(b.integral.toFixed(6)), b.count]);

    it('linear: splits lines at bucket edges, so buckets add up to the total', () => {
      knots();
      expect(rows(db.integral(q))).toEqual([
        [T0, 1600, 2],
        [T0 + HOUR, 1600, 1],
        [T0 + 2 * HOUR, 0, 1],
      ]);
      expect(rows(db.integral({ ...q, bucket: '1d' }))).toEqual([[T0, 3200, 4]]);
    });

    it('none: only counts lines between points in the same bucket', () => {
      knots();
      expect(rows(db.integral({ ...q, interpolate: 'none' }))).toEqual([
        [T0, 800, 2],
        [T0 + HOUR, 0, 1],
        [T0 + 2 * HOUR, 0, 1],
      ]);
    });

    it('linear: uses the points just outside the range, clipped to it', () => {
      knots();
      const r = { ...q, from: T0 + 30 * MIN, to: T0 + 100 * MIN };
      expect(rows(db.integral(r))).toEqual([
        [T0, 350 + 800, 1],
        [T0 + HOUR, 800 + 600, 1],
      ]);
      expect(rows(db.integral({ ...r, interpolate: 'none' }))).toEqual([
        [T0, 0, 1],
        [T0 + HOUR, 0, 1],
      ]);
      // Adjacent ranges add up to the whole.
      const sum = (from: number, to: number) => db.integral({ ...q, from, to })[0]!.buckets.reduce((s, b) => s + b.integral, 0);
      expect(sum(T0, T0 + 50 * MIN) + sum(T0 + 50 * MIN, T0 + 3 * HOUR)).toBeCloseTo(3200, 9);
    });

    it('linear: fills buckets inside a gap, even when the range has no points', () => {
      db.write([
        { metric: 'power', ts: T0, value: 0 },
        { metric: 'power', ts: T0 + 3 * HOUR, value: 60 },
      ]);
      expect(rows(db.integral(q))).toEqual([
        [T0, 600, 1],
        [T0 + HOUR, 1800, 0],
        [T0 + 2 * HOUR, 3000, 0],
      ]);
      expect(rows(db.integral({ ...q, from: T0 + HOUR, to: T0 + 2 * HOUR }))).toEqual([[T0 + HOUR, 1800, 0]]);
      expect(db.integral({ ...q, from: T0 + HOUR, to: T0 + 2 * HOUR, interpolate: 'none' })).toEqual([]);
    });

    it('defaults to value × seconds, per series', () => {
      series('power', { room: 'a' }, [1, 1, 1, 1, 1, 1, 1], T0, 10 * MIN);
      series('power', { room: 'b' }, [2, 2, 2, 2, 2, 2, 2], T0, 10 * MIN);
      const r = db.integral({ metric: 'power', from: T0, to: T0 + HOUR, bucket: '1h' });
      expect(r.map((s) => [s.tags.room, s.buckets[0]!.integral])).toEqual([
        ['a', 3600],
        ['b', 7200],
      ]);
      expect(db.integral({ metric: 'nothing', from: T0, to: T0 + HOUR, bucket: '1h' })).toEqual([]);
    });

    it('the trapezoids() SQL aggregate does not depend on row order', () => {
      // More rows than its initial buffer, fed in a scrambled order.
      const pts = Array.from({ length: 100 }, (_, i) => [i * 1000, (i * 37) % 11]);
      const expected = pts.slice(1).reduce((s, [t, v], i) => s + ((v! + pts[i]![1]!) / 2) * (t! - pts[i]![0]!), 0);
      const scrambled = pts.map((_, i) => pts[(i * 61) % 100]!);
      const sql = `SELECT trapezoids(v, t) AS area FROM (SELECT j.value ->> 0 AS t, j.value ->> 1 AS v FROM json_each(?) j)`;
      expect((db.sqlite.prepare(sql).get(JSON.stringify(scrambled)) as { area: number }).area).toBeCloseTo(expected, 9);
      expect((db.sqlite.prepare(sql).get(JSON.stringify(pts)) as { area: number }).area).toBeCloseTo(expected, 9);
    });

    it('validates its options', () => {
      expect(() => db.integral({ ...q, interpolate: 'step' as never })).toThrow(/interpolate/);
      expect(() => db.integral({ ...q, unit: 0 })).toThrow(/unit/);
      expect(() => db.integral({ ...q, source: 'rollup', bucket: '30m' })).toThrow(/multiple of one hour/);
      expect(() => db.integral({ ...q, source: 'nope' as never })).toThrow(/source/);
    });
  });

  describe('calendar', () => {
    it('groups by UTC day, week (Monday), month and year', () => {
      // 2026-03-28 is a Saturday. One point per 6 hours for 5 days.
      series('m', {}, Array.from({ length: 20 }, (_, i) => i), T0, 6 * HOUR);
      const q = { metric: 'm', from: T0, to: T0 + 10 * DAY };
      const days = db.calendar({ ...q, unit: 'day' })[0]!.periods;
      expect(days.map((p) => [p.period, p.start, p.count, p.first, p.last])).toEqual([
        ['2026-03-28', T0, 4, 0, 3],
        ['2026-03-29', T0 + DAY, 4, 4, 7],
        ['2026-03-30', T0 + 2 * DAY, 4, 8, 11],
        ['2026-03-31', T0 + 3 * DAY, 4, 12, 15],
        ['2026-04-01', T0 + 4 * DAY, 4, 16, 19],
      ]);
      const weeks = db.calendar({ ...q, unit: 'week' })[0]!.periods;
      expect(weeks.map((p) => [p.period, p.start, p.count])).toEqual([
        ['2026-03-23', Date.UTC(2026, 2, 23), 8],
        ['2026-03-30', Date.UTC(2026, 2, 30), 12],
      ]);
      const months = db.calendar({ ...q, unit: 'month' })[0]!.periods;
      expect(months.map((p) => [p.period, p.start, p.count])).toEqual([
        ['2026-03', Date.UTC(2026, 2, 1), 16],
        ['2026-04', Date.UTC(2026, 3, 1), 4],
      ]);
      expect(db.calendar({ ...q, unit: 'year' })[0]!.periods.map((p) => [p.period, p.start, p.count])).toEqual([['2026', Date.UTC(2026, 0, 1), 20]]);
    });

    it('local time days start at local midnight', () => {
      series('m', {}, [1, 2, 3], T0, 12 * HOUR);
      const periods = db.calendar({ metric: 'm', from: T0, to: T0 + DAY * 2, unit: 'day', timezone: 'local' })[0]!.periods;
      for (const p of periods) {
        const d = new Date(p.start);
        expect([d.getHours(), d.getMinutes()]).toEqual([0, 0]);
        expect(p.period).toBe(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
    });
  });

  describe('rollup', () => {
    beforeEach(() => {
      // Two days of a point every 7 minutes.
      const values = Array.from({ length: Math.floor((2 * DAY) / (7 * MIN)) }, (_, i) => Math.sin(i / 10) * 10);
      series('temp', { room: 'kitchen' }, values, T0 + 3 * MIN, 7 * MIN);
      series('temp', { room: 'living' }, values.map((v) => v + 5), T0 + 1 * MIN, 7 * MIN);
    });

    it('re-aggregates exactly the same as the raw data, and is idempotent', () => {
      expect(db.rollup({ from: T0 + 30 * MIN, to: T0 + 2 * DAY - 30 * MIN })).toBe(2 * 48); // rounded out to whole hours
      expect(db.rollup({ from: T0, to: T0 + 2 * DAY })).toBe(2 * 48);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM point_1h').get()).toEqual({ n: 96 });

      const q = { metric: 'temp', from: T0, to: T0 + 2 * DAY, bucket: '6h' } as const;
      const strip = (r: ReturnType<TimeSeriesDB['window']>) => r.map((s) => ({ tagSet: s.tagSet, buckets: s.buckets }));
      expectClose(strip(db.window({ ...q, source: 'rollup' })), strip(db.window(q)));
      expectClose(db.aggregate({ ...q, source: 'rollup' }), db.aggregate(q));
      expectClose(db.aggregateBy({ ...q, groupBy: 'room', source: 'rollup' }), db.aggregateBy({ ...q, groupBy: 'room' }));
    });

    it('rebuilds the exact integral from the rollup, with and without interpolation', () => {
      db.rollup({ from: T0, to: T0 + 2 * DAY });
      for (const interpolate of ['linear', 'none'] as const) {
        const q = { metric: 'temp', from: T0 + 6 * HOUR, to: T0 + 42 * HOUR, bucket: '6h', interpolate };
        const raw = db.integral(q);
        expect(raw).toHaveLength(2);
        expectClose(db.integral({ ...q, source: 'rollup' }), raw);
        // The rollup covers the hours that start in the range.
        expectClose(db.integral({ ...q, source: 'rollup', from: T0 + 5 * HOUR + 1, to: T0 + 41 * HOUR + 1 }), raw);
      }
    });

    it('can roll up a subset of series and validates rollup queries', () => {
      expect(db.rollup({ from: T0, to: T0 + DAY, where: { room: 'living' } })).toBe(24);
      expect(() => db.window({ metric: 'temp', from: T0, to: T0 + DAY, bucket: '30m', source: 'rollup' })).toThrow(/multiple of one hour/);
      expect(() => db.aggregate({ metric: 'temp', from: T0, to: T0 + DAY, source: 'rollup', value: { gt: 1 } })).toThrow(/value filter/);
    });

    it('retention keeps series alive while they have rollups', () => {
      db.rollup({ from: T0, to: T0 + 2 * DAY });
      const r1 = db.applyRetention({ rawBefore: T0 + 3 * DAY });
      expect(r1).toMatchObject({ rollups: 0, series: 0 });
      expect(r1.points).toBeGreaterThan(0);
      expect(db.aggregate({ metric: 'temp', from: T0, to: T0 + 2 * DAY, source: 'rollup' })).toHaveLength(2);

      expect(db.applyRetention({ rollupBefore: T0 + DAY })).toEqual({ points: 0, rollups: 48, series: 0 });
      expect(db.applyRetention({ rollupBefore: T0 + 2 * DAY })).toEqual({ points: 0, rollups: 48, series: 2 });
      expect(db.findSeries()).toEqual([]);
    });
  });

  describe('deleting', () => {
    beforeEach(() => {
      series('a', { k: '1' }, [1, 2, 3]);
      series('a', { k: '2' }, [1, 2, 3]);
      series('b', {}, [1]);
    });

    it('deletePoints removes a range', () => {
      expect(db.deletePoints({ metric: 'a', from: T0 + 10 * MIN, to: T0 + DAY })).toBe(4);
      expect(db.aggregate({ metric: 'a', from: T0, to: T0 + DAY }).map((r) => r.count)).toEqual([1, 1]);
    });

    it('deleteSeries cascades to points and tags, and new writes recreate the series', () => {
      expect(() => db.deleteSeries({})).toThrow(/refusing/);
      expect(db.deleteSeries({ metric: 'a', where: { k: '1' } })).toBe(1);
      expect(db.findSeries({ metric: 'a' }).map((s) => s.tags)).toEqual([{ k: '2' }]);
      expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM series_tag WHERE value = '1'").get()).toEqual({ n: 0 });
      expect(db.write({ metric: 'a', tags: { k: '1' }, ts: T0, value: 9 })).toBe(1);
      expect(db.latest({ metric: 'a', where: { k: '1' } })[0]!.value).toBe(9);
    });
  });

  it('buckets negative (pre-1970) timestamps correctly', () => {
    series('old', {}, [1, 2, 3, 4], -2 * HOUR, 30 * MIN);
    const b = db.window({ metric: 'old', from: -2 * HOUR, to: 0, bucket: '1h' })[0]!.buckets;
    expect(b.map((r) => [r.bucket, r.count, r.mean])).toEqual([
      [-2 * HOUR, 2, 1.5],
      [-HOUR, 2, 3.5],
    ]);
  });

  it('discovery', () => {
    series('cpu', { host: 'a', dc: 'x' }, [1]);
    series('cpu', { host: 'b', dc: 'x' }, [1]);
    series('mem', { host: 'a' }, [1]);
    expect(db.metrics()).toEqual([
      { metric: 'cpu', seriesCount: 2 },
      { metric: 'mem', seriesCount: 1 },
    ]);
    expect(db.tagKeys()).toEqual(['dc', 'host']);
    expect(db.tagKeys('mem')).toEqual(['host']);
    expect(db.tagValues('host')).toEqual([
      { value: 'a', seriesCount: 2 },
      { value: 'b', seriesCount: 1 },
    ]);
    expect(db.tagValues('host', 'cpu')).toHaveLength(2);
  });
});

describe('connections', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'iridium-ts-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('persists to a file and can be reopened read-only', () => {
    const file = join(dir, 'ts.db');
    const w = new TimeSeriesDB(file);
    expect(w.sqlite.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    w.write({ metric: 'm', tags: { a: '1' }, ts: T0, value: 42 });
    w.close();

    const r = new TimeSeriesDB(file, { readonly: true, fileMustExist: true });
    expect(r.latest()[0]).toMatchObject({ metric: 'm', tags: { a: '1' }, value: 42 });
    expect(r.aggregate({ from: T0, to: T0 + 1 })[0]!.first).toBe(42);
    expect(() => r.write({ metric: 'm', ts: T0 + 1, value: 1 })).toThrow();
    r.close();
  });

  it('works on an existing node:sqlite connection and leaves it open', () => {
    const raw = new DatabaseSync(':memory:');
    const tsdb = new TimeSeriesDB(raw);
    tsdb.write({ metric: 'm', ts: T0, value: 1 });
    tsdb.close();
    expect(raw.prepare('SELECT first(value, ts) AS f FROM point').get()).toEqual({ f: 1 });
    raw.close();
  });

  it("joins a transaction the caller started on the connection", () => {
    const raw = new DatabaseSync(':memory:');
    const tsdb = new TimeSeriesDB(raw);
    raw.exec('BEGIN');
    tsdb.write([{ metric: 'm', ts: T0, value: 1 }]);
    raw.exec('ROLLBACK');
    tsdb.clearSeriesCache(); // the series was rolled back outside the library's knowledge
    expect(tsdb.findSeries()).toEqual([]);
    expect(tsdb.write({ metric: 'm', ts: T0, value: 2 })).toBe(1);
    raw.close();
  });

  it('fileMustExist refuses to create a new file', () => {
    expect(() => new TimeSeriesDB(join(dir, 'missing.db'), { fileMustExist: true })).toThrow(/does not exist/);
    expect(() => new TimeSeriesDB(join(dir, 'missing.db'), { readonly: true })).toThrow();
  });
});

describe('parseDuration', () => {
  it('parses numbers and unit strings', () => {
    expect(parseDuration(1500)).toBe(1500);
    expect(parseDuration('500ms')).toBe(500);
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('1.5h')).toBe(5_400_000);
    expect(parseDuration('1d')).toBe(DAY);
    expect(parseDuration('2w')).toBe(14 * DAY);
    expect(() => parseDuration('1y')).toThrow(/cannot parse/);
    expect(() => parseDuration(0)).toThrow(/positive/);
    expect(() => parseDuration(1.5)).toThrow(/whole/);
  });
});

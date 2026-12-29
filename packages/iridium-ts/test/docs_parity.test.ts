/**
 * Runs the sample queries from docs/queries.sql against the same data as the
 * library and checks that both give the same answers. The docs use window
 * functions for first/last and JSON tag filters; the library uses custom
 * aggregates and generated SQL, so this is an independent cross-check.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { TimeSeriesDB } from '../src/index.ts';
import { DAY, HOUR, SERIES, T0, T_END, expectClose, generatePoints, loadDocQueries, paramsFor } from './support/fixtures.ts';

const docs = loadDocQueries();
const points = generatePoints();

const FROM = T0 + 5 * HOUR + 123;
const TO = T0 + 50 * HOUR;

type Row = Record<string, any>;

describe('docs/queries.sql parity', () => {
  let tsdb: TimeSeriesDB;

  const run = (label: string, params: Record<string, unknown>, index = 0): Row[] => {
    const sql = docs.get(label)?.[index];
    if (!sql) throw new Error(`no statement ${index} in section ${label}`);
    const stmt = tsdb.sqlite.prepare(sql);
    if (stmt.columns().length === 0) {
      stmt.run(paramsFor(sql, params));
      return [];
    }
    return stmt.all(paramsFor(sql, params)) as Row[];
  };
  const id = (i: number) => tsdb.seriesId(SERIES[i]!.metric, SERIES[i]!.tags);

  beforeEach(() => {
    tsdb = new TimeSeriesDB();
    tsdb.write(points);
  });

  it('parses all sections of the docs', () => {
    for (const label of ['1a', '1b', '1c', '2', '2b', '2c', '3', '4', '5', '6', '7', '8', '9', '9b', '10', '11', '12', '13', '14', '14b', '15', '16']) {
      expect(docs.get(label)?.length, `section ${label}`).toBeGreaterThan(0);
    }
  });

  it('1. series and points written with the docs SQL are read back by the library', () => {
    const viaDocs = new TimeSeriesDB();
    const db = viaDocs.sqlite;
    const [upsert, tags, insert] = [docs.get('1a')![0]!, docs.get('1b')![0]!, docs.get('1c')![0]!].map((s) => db.prepare(s));
    viaDocs.transaction(() => {
      for (const p of points) {
        const t = JSON.stringify(p.tags);
        const { series_id } = upsert!.get({ metric: p.metric, tags: t }) as { series_id: number };
        tags!.run({ series_id, tags: t });
        insert!.run({ series_id, ts: p.ts as number, value: p.value });
      }
    });

    // The library computes the same canonical tag_set, so it finds the existing series.
    for (const s of SERIES) {
      const docsId = (db.prepare('SELECT series_id FROM series WHERE metric = ? AND tag_set = ?').get(s.metric, tsdb.findSeries({ metric: s.metric, where: s.tags })[0]!.tagSet) as any)
        .series_id;
      expect(viaDocs.seriesId(s.metric, s.tags)).toBe(docsId);
    }
    const strip = (r: { points: unknown[]; metric: string; tagSet: string; tags: unknown }) => ({ metric: r.metric, tagSet: r.tagSet, tags: r.tags, points: r.points });
    expect(viaDocs.raw({ from: T0, to: T_END }).map(strip)).toEqual(tsdb.raw({ from: T0, to: T_END }).map(strip));
  });

  it('2. find series by tag filter (AND, IN, NOT)', () => {
    const ids = (rows: Row[]) => rows.map((r) => r.series_id).sort();
    const lib = (q: Parameters<TimeSeriesDB['findSeries']>[0]) => tsdb.findSeries(q).map((s) => s.seriesId).sort();

    expect(lib({ metric: 'temperature', where: { site: 'gent', room: 'kitchen' } })).toEqual(
      ids(run('2', { metric: 'temperature', filter: '{"site":"gent","room":"kitchen"}' })),
    );
    expect(lib({ metric: 'temperature' })).toEqual(ids(run('2', { metric: 'temperature', filter: '{}' })));
    expect(lib({ metric: 'temperature', where: { room: ['kitchen', 'living'] } })).toEqual(ids(run('2b', { metric: 'temperature' })));
    expect(lib({ metric: 'temperature', where: { room: { ne: 'garage' } } })).toEqual(ids(run('2c', { metric: 'temperature' })));
  });

  it('3. raw points in a time range with tag filter', () => {
    const expected = run('3', { metric: 'temperature', filter: '{"site":"gent"}', from: FROM, to: TO });
    const actual = tsdb
      .raw({ metric: 'temperature', where: { site: 'gent' }, from: FROM, to: TO })
      .flatMap((s) => s.points.map((p) => ({ tag_set: s.tagSet, ts: p.ts, time_utc: new Date(p.ts).toISOString(), value: p.value })));
    expect(expected.length).toBeGreaterThan(100);
    expectClose(actual, expected);
  });

  it('4. single aggregate over a time range', () => {
    const expected = run('4', { metric: 'temperature', filter: '{"site":"gent"}', from: FROM, to: TO });
    const actual = tsdb
      .aggregate({ metric: 'temperature', where: { site: 'gent' }, from: FROM, to: TO })
      .map((r) => ({ tag_set: r.tagSet, count: r.count, mean: r.mean, min: r.min, max: r.max, first: r.first, last: r.last }));
    expect(expected).toHaveLength(3);
    expectClose(actual, expected);
  });

  it('5. aggregates per time window, per series', () => {
    const expected = run('5', { metric: 'temperature', filter: '{"room":"kitchen"}', from: FROM, to: TO, bucket_ms: HOUR });
    const actual = tsdb.window({ metric: 'temperature', where: { room: 'kitchen' }, from: FROM, to: TO, bucket: '1h' }).flatMap((s) =>
      s.buckets.map((b) => ({ tag_set: s.tagSet, bucket: b.bucket, count: b.count, mean: b.mean, min: b.min, max: b.max, first: b.first, last: b.last })),
    );
    expect(expected.length).toBe(2 * 45);
    expectClose(actual, expected);
  });

  it('6. time windows grouped by a tag across series', () => {
    const expected = run('6', { metric: 'temperature', group_key: 'room', from: FROM, to: TO, bucket_ms: 15 * 60_000 });
    const actual = tsdb
      .windowBy({ metric: 'temperature', groupBy: 'room', from: FROM, to: TO, bucket: '15m' })
      .flatMap((g) => g.buckets.map((b) => ({ room: g.group.room, bucket: b.bucket, mean: b.mean, min: b.min, max: b.max, count: b.count })));
    expectClose(actual, expected);
  });

  it('7. last value per series', () => {
    const expected = run('7', { metric: 'temperature' });
    const actual = tsdb.latest({ metric: 'temperature' }).map((r) => ({ tag_set: r.tagSet, ts: r.ts, value: r.value }));
    expect(expected).toHaveLength(4);
    expectClose(actual, expected);
  });

  it('8. gap filling: null, previous (LOCF) and zero', () => {
    const series_id = id(2); // t3 has a 5-hour gap
    const params = { series_id, from: FROM, to: TO, bucket_ms: HOUR };
    const expected = run('8', params);
    const q = { seriesId: series_id, from: FROM, to: TO, bucket: HOUR };
    const [nul, prev, zero] = (['null', 'previous', 'zero'] as const).map((fill) => tsdb.window({ ...q, fill })[0]!.buckets);
    expect(expected.filter((r) => r.mean === null)).toHaveLength(5);
    expectClose(
      nul!.map((b, i) => ({ bucket: b.bucket, mean: b.mean, mean_filled: prev![i]!.mean, mean_zero: zero![i]!.mean })),
      expected.map((r) => ({ bucket: r.bucket, mean: r.mean, mean_filled: r.mean_filled, mean_zero: r.mean_zero })),
    );
  });

  it('9. delta / rate per window for counters, with reset', () => {
    const series_id = id(5);
    const expected = run('9', { series_id, from: T0, to: T_END, bucket_ms: HOUR });
    const actual = tsdb
      .delta({ seriesId: series_id, from: T0, to: T_END, bucket: '1h' })[0]!
      .buckets.map((b) => ({ bucket: b.bucket, last: b.last, delta: b.delta, rate_per_sec: b.rate }));
    // The reset happened: the counter dropped, and the new value counts as the delta.
    const resets = actual.filter((b, i) => i > 0 && b.last < actual[i - 1]!.last);
    expect(resets).toHaveLength(1);
    expect(resets[0]!.delta).toBe(resets[0]!.last);
    expectClose(actual, expected);
  });

  it('9b. integral per window, interpolated across bucket edges, gaps and the range edges', () => {
    const series_id = id(2); // t3 has a 5-hour gap
    const expected = run('9b', { series_id, from: FROM, to: TO, bucket_ms: HOUR });
    const buckets = tsdb.integral({ seriesId: series_id, from: FROM, to: TO, bucket: '1h' })[0]!.buckets;
    expect(expected).toHaveLength(45);
    expect(buckets.filter((b) => b.count === 0)).toHaveLength(5); // the gap
    expectClose(
      buckets.map((b) => ({ bucket: b.bucket, integral: b.integral })),
      expected,
    );
  });

  it('10. moving average over a sliding time window', () => {
    const series_id = id(0);
    const expected = run('10', { series_id, from: T0, to: TO });
    const actual = tsdb
      .moving({ seriesId: series_id, from: T0, to: TO, window: '15m' })[0]!
      .points.map((p) => ({ ts: p.ts, value: p.value, moving_avg_15m: p.mean, moving_max_15m: p.max }));
    expectClose(actual, expected);
  });

  it('11. top N series by an aggregate', () => {
    const expected = run('11', { metric: 'temperature', from: FROM, to: TO, n: 3 });
    const actual = tsdb.top({ metric: 'temperature', from: FROM, to: TO, by: 'mean', limit: 3 }).map((r) => ({ tag_set: r.tagSet, mean: r.mean, max: r.max }));
    expectClose(actual, expected);
  });

  it('12. threshold breaches per window (filter on the value)', () => {
    const series_id = id(1);
    const expected = run('12', { series_id, from: FROM, to: TO, bucket_ms: HOUR, threshold: 21 });
    const actual = tsdb
      .window({ seriesId: series_id, from: FROM, to: TO, bucket: '1h', value: { gt: 21 } })[0]!
      .buckets.map((b) => ({ bucket: b.bucket, readings_above: b.count, first_breach_ts: b.firstTs, peak: b.max }));
    expect(expected.length).toBeGreaterThan(10);
    expectClose(actual, expected);
  });

  it('13. calendar days in local time', () => {
    const series_id = id(0);
    const expected = run('13', { series_id, from: T0, to: T_END });
    const actual = tsdb
      .calendar({ seriesId: series_id, from: T0, to: T_END, unit: 'day', timezone: 'local' })[0]!
      .periods.map((p) => ({ day_local: p.period, mean: p.mean, min: p.min, max: p.max, count: p.count }));
    expectClose(actual, expected);
  });

  it('14. hourly rollup and re-aggregation from the rollup', () => {
    const snapshot = () => tsdb.sqlite.prepare('SELECT * FROM point_1h ORDER BY series_id, bucket').all();

    tsdb.rollup({ from: T0, to: T_END });
    const viaLib = snapshot();
    tsdb.sqlite.exec('DELETE FROM point_1h');
    run('14', { from: T0, to: T_END });
    expect(viaLib.length).toBe(SERIES.length * 72 - 5); // t3 misses 5 hours
    expectClose(viaLib, snapshot());

    const series_id = id(0);
    const expected = run('14b', { series_id, from: T0, to: T_END, bucket_ms: DAY });
    const actual = tsdb
      .window({ seriesId: series_id, from: T0, to: T_END, bucket: '1d', source: 'rollup' })[0]!
      .buckets.map((b) => ({ bucket: b.bucket, count: b.count, mean: b.mean, min: b.min, max: b.max, first: b.first, last: b.last }));
    expect(actual).toHaveLength(3);
    expectClose(actual, expected);
  });

  it('15. retention', () => {
    const other = new TimeSeriesDB();
    other.write(points);
    const [deletePoints, pruneSeries] = docs.get('15')!.map((s) => tsdb.sqlite.prepare(s));
    const count = (t: TimeSeriesDB, table: string) => t.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();

    // Partial: old points go, every series still has data.
    let cutoff = T0 + DAY + 1;
    let viaDocs = { points: deletePoints!.run({ cutoff }).changes, series: pruneSeries!.run().changes };
    let viaLib = other.applyRetention({ rawBefore: cutoff });
    expect(viaDocs.points).toBeGreaterThan(1000);
    expect(viaLib).toEqual({ ...viaDocs, rollups: 0 });
    expect(count(other, 'point')).toEqual(count(tsdb, 'point'));

    // Everything: series without data are pruned (with their tags).
    cutoff = T_END;
    viaDocs = { points: deletePoints!.run({ cutoff }).changes, series: pruneSeries!.run().changes };
    viaLib = other.applyRetention({ rawBefore: cutoff });
    expect(viaLib).toEqual({ ...viaDocs, rollups: 0 });
    expect(viaLib.series).toBe(SERIES.length);
    expect(count(other, 'series_tag')).toEqual({ n: 0 });
  });

  it('16. discovery', () => {
    expect(tsdb.metrics().map((m) => ({ metric: m.metric, series_count: m.seriesCount }))).toEqual(run('16', {}, 0));
    expect(tsdb.tagKeys('temperature').map((key) => ({ key }))).toEqual(run('16', { metric: 'temperature' }, 1));
    expect(tsdb.tagValues('room', 'temperature').map((v) => ({ value: v.value, series_count: v.seriesCount }))).toEqual(
      run('16', { metric: 'temperature', key: 'room' }, 2),
    );
  });
});

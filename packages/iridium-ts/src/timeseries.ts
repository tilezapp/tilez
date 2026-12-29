import { existsSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { assertFillable, fillBuckets, validateFill } from './fill.ts';
import { type Chunk, integrate } from './integral.ts';
import { SCHEMA, SCHEMA_VERSION } from './schema.ts';
import { Params, bucketExpr, isEmptySelector, selectorCondition, valueConditions } from './sql.ts';
import type {
  AggregateField,
  AggregateQuery,
  Aggregates,
  BucketRow,
  CalendarQuery,
  CalendarRow,
  DeltaQuery,
  GroupAggregate,
  GroupBuckets,
  GroupedAggregateQuery,
  GroupedWindowQuery,
  IntegralQuery,
  IntegralRow,
  LatestPoint,
  LatestQuery,
  MetricInfo,
  MovingQuery,
  MovingRow,
  Point,
  PointInput,
  RangeQuery,
  RawQuery,
  RetentionOptions,
  RetentionResult,
  RollupOptions,
  Sample,
  SeriesAggregate,
  SeriesBuckets,
  SeriesCalendar,
  SeriesDeltas,
  SeriesInfo,
  SeriesIntegrals,
  SeriesMoving,
  SeriesPoints,
  SeriesSelector,
  TagValueInfo,
  Tags,
  TopQuery,
  WindowQuery,
} from './types.ts';
import {
  HOUR_MS,
  assertFiniteNumber,
  assertNonEmptyString,
  ceilTo,
  floorTo,
  formatTagSet,
  normalizeTags,
  parseDuration,
  parseTagSet,
  toMs,
} from './util.ts';

export interface TimeSeriesOptions {
  /**
   * Open the database read-only. The schema must already exist. When you pass
   * an existing connection, set this if that connection is read-only, so the
   * schema is not created.
   */
  readonly?: boolean;
  /** Throw if the database file does not exist (a read-only open always requires it). */
  fileMustExist?: boolean;
  /** Milliseconds to wait for a lock held by another connection. Default 5000. */
  timeout?: number;
  /** Use write-ahead logging (concurrent readers while writing). Default `true`. */
  wal?: boolean;
  /** Maximum number of prepared statements kept for reuse. Default 200. */
  statementCacheSize?: number;
}

type Db = DatabaseSync;
type Statement = StatementSync;

interface SeriesRow {
  seriesId: number;
  metric: string;
  tagSet: string;
}

/** Where to read aggregates from, and how to aggregate them. */
const SOURCES = {
  raw: {
    table: 'point',
    ts: 'ts',
    aggregates: `COUNT(*) AS count, SUM(p.value) AS sum, AVG(p.value) AS mean,
      MIN(p.value) AS min, MAX(p.value) AS max,
      first(p.value, p.ts) AS first, last(p.value, p.ts) AS last,
      MIN(p.ts) AS firstTs, MAX(p.ts) AS lastTs`,
  },
  // Re-aggregating rollups: weighted mean (sum / count), and first/last chosen
  // by their own timestamps, so results are exact, not averages of averages.
  rollup: {
    table: 'point_1h',
    ts: 'bucket',
    aggregates: `SUM(p.cnt) AS count, SUM(p.sum) AS sum, SUM(p.sum) / SUM(p.cnt) AS mean,
      MIN(p.min) AS min, MAX(p.max) AS max,
      first(p.first, p.first_ts) AS first, last(p.last, p.last_ts) AS last,
      MIN(p.first_ts) AS firstTs, MAX(p.last_ts) AS lastTs`,
  },
} as const;

const AGGREGATE_FIELDS: readonly AggregateField[] = ['count', 'sum', 'mean', 'min', 'max', 'first', 'last'];

const CALENDAR = {
  // [period expression for a SQLite time value X, suffix that turns a period into a full date]
  day: [(x: string) => `date(${x})`, ''],
  week: [(x: string) => `date(${x}, 'weekday 0', '-6 days')`, ''],
  month: [(x: string) => `strftime('%Y-%m', ${x})`, '-01'],
  year: [(x: string) => `strftime('%Y', ${x})`, '-01-01'],
} as const;

/**
 * Registers the aggregate functions the library uses, all correct regardless
 * of row order:
 * - `first(value, ts)`, `last(value, ts)`: the value at the earliest / latest timestamp
 * - `trapezoids(value, ts)`: the area under the line through the points
 *   (trapezoidal rule), in value × ms
 */
export function registerFunctions(db: Db): void {
  type Acc = { v: number | null; t: number };
  const register = (name: string, initial: number, wins: (t: number, best: number) => boolean) =>
    // The typings restrict the accumulator to SQL values, but node:sqlite
    // accepts any JS value; a mutable object avoids an allocation per row.
    db.aggregate(name, {
      start: (): Acc => ({ v: null, t: initial }),
      step: (a: Acc, v: number, t: number) => {
        if (wins(t, a.t)) {
          a.t = t;
          a.v = v;
        }
        return a;
      },
      result: (a: Acc) => a.v,
      deterministic: true,
    } as never);
  register('first', Infinity, (t, best) => t < best);
  register('last', -Infinity, (t, best) => t > best);

  // Points arrive in timestamp order in practice (primary key order), but
  // SQLite does not promise that: they are buffered, and sorted only if needed.
  type Trap = { n: number; ts: Float64Array; vs: Float64Array; area: number; sorted: boolean };
  db.aggregate('trapezoids', {
    start: (): Trap => ({ n: 0, ts: new Float64Array(16), vs: new Float64Array(16), area: 0, sorted: true }),
    step: (a: Trap, v: number, t: number) => {
      const n = a.n;
      if (n === a.ts.length) {
        const ts = new Float64Array(n * 2);
        const vs = new Float64Array(n * 2);
        ts.set(a.ts);
        vs.set(a.vs);
        a.ts = ts;
        a.vs = vs;
      }
      if (n > 0) {
        const pt = a.ts[n - 1]!;
        if (t < pt) a.sorted = false;
        else a.area += (v + a.vs[n - 1]!) * (t - pt);
      }
      a.ts[n] = t;
      a.vs[n] = v;
      a.n = n + 1;
      return a;
    },
    result: (a: Trap) => {
      if (a.sorted) return a.area / 2;
      const order = Array.from({ length: a.n }, (_, i) => i).sort((i, j) => a.ts[i]! - a.ts[j]!);
      let area = 0;
      for (let k = 1; k < order.length; k++) {
        const [i, j] = [order[k - 1]!, order[k]!];
        area += (a.vs[i]! + a.vs[j]!) * (a.ts[j]! - a.ts[i]!);
      }
      return area / 2;
    },
    deterministic: true,
  } as never);
}

/**
 * A time-series database on SQLite.
 *
 * A *series* is one metric plus a fixed set of tags, e.g.
 * `temperature {site=gent, room=kitchen}`; a *point* is a (timestamp, value)
 * in a series. Timestamps are epoch milliseconds, UTC.
 *
 * All methods are synchronous (node:sqlite `DatabaseSync`).
 */
export class TimeSeriesDB {
  /** The underlying node:sqlite connection, for custom queries. */
  readonly sqlite: Db;

  private readonly ownsConnection: boolean;
  private closed = false;
  private transactionDepth = 0;
  private readonly statements = new Map<string, Statement>();
  private readonly statementCacheSize: number;
  private readonly seriesCache = new Map<string, number>();
  private readonly writeBatch: (points: readonly PointInput[]) => number;
  private readonly writeSeriesBatch: (seriesId: number, samples: readonly Sample[]) => number;
  private readonly ensureSeries: (metric: string, tagSet: string, tags: [string, string][]) => number;

  /**
   * @param database  a file path, `':memory:'` (default), or an open
   *                  node:sqlite `DatabaseSync` (which is then not closed by `close()`).
   */
  constructor(database: string | Db = ':memory:', options: TimeSeriesOptions = {}) {
    const readonly = options.readonly ?? false;
    if (typeof database === 'string') {
      if (options.fileMustExist && database !== ':memory:' && !database.startsWith('file:') && !existsSync(database)) {
        throw new Error(`database file does not exist: ${database}`);
      }
      this.sqlite = new DatabaseSync(database, {
        readOnly: readonly,
        timeout: options.timeout ?? 5000,
        enableForeignKeyConstraints: true,
      });
      this.ownsConnection = true;
    } else {
      this.sqlite = database;
      this.ownsConnection = false;
    }
    this.statementCacheSize = options.statementCacheSize ?? 200;

    const db = this.sqlite;
    if (!readonly) {
      if (options.wal !== false) db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
    }
    db.exec('PRAGMA foreign_keys = ON'); // the default in node:sqlite, but not for connections opened elsewhere
    registerFunctions(db);

    if (!readonly) {
      db.exec(SCHEMA);
      const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (user_version === 0) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }

    const upsertSeries = db.prepare(
      `INSERT INTO series (metric, tag_set) VALUES (?, ?)
       ON CONFLICT (metric, tag_set) DO UPDATE SET metric = excluded.metric
       RETURNING series_id`,
    );
    const insertTag = db.prepare('INSERT OR IGNORE INTO series_tag (series_id, key, value) VALUES (?, ?, ?)');
    this.ensureSeries = (metric, tagSet, tags) =>
      this.inTransaction(() => {
        const id = (upsertSeries.get(metric, tagSet) as { series_id: number }).series_id;
        for (const [k, v] of tags) insertTag.run(id, k, v);
        return id;
      });

    const insertPoint = db.prepare(
      `INSERT INTO point (series_id, ts, value) VALUES (?, ?, ?)
       ON CONFLICT (series_id, ts) DO UPDATE SET value = excluded.value`,
    );
    const writeOne = (seriesId: number, ts: number, value: number) => Number(insertPoint.run(seriesId, ts, value).changes);

    this.writeBatch = (points) =>
      this.inTransaction(() => {
        let n = 0;
        for (const p of points) {
          if (p === null || typeof p !== 'object') throw new TypeError('point must be an object { metric, tags, ts, value }');
          const ts = toMs(p.ts, 'ts');
          assertFiniteNumber(p.value, 'value');
          n += writeOne(this.seriesId(p.metric, p.tags), ts, p.value);
        }
        return n;
      });

    this.writeSeriesBatch = (seriesId, samples) =>
      this.inTransaction(() => {
        let n = 0;
        for (const s of samples) {
          const [t, value] = Array.isArray(s) ? s : [(s as { ts: number }).ts, (s as { value: number }).value];
          const ts = toMs(t, 'ts');
          assertFiniteNumber(value, 'value');
          n += writeOne(seriesId, ts, value);
        }
        return n;
      });
  }

  /** Closes the connection (only if this instance opened it). */
  close(): void {
    this.statements.clear();
    if (this.ownsConnection && !this.closed) {
      this.closed = true;
      this.sqlite.close();
    }
  }

  /**
   * Runs `fn` in a transaction: committed when `fn` returns, rolled back when
   * it throws. Calls can be nested. `fn` must be synchronous.
   */
  transaction<T>(fn: () => T): T {
    return this.withCacheRollback(() => this.inTransaction(fn));
  }

  // =========================================================================
  // Writing
  // =========================================================================

  /**
   * Returns the id of the series for `metric` + `tags`, creating it if needed.
   * Ids are cached in memory.
   */
  seriesId(metric: string, tags?: Tags): number {
    assertNonEmptyString(metric, 'metric');
    const sorted = normalizeTags(tags);
    const tagSet = formatTagSet(sorted);
    const key = `${metric}\u0000${tagSet}`;
    let id = this.seriesCache.get(key);
    if (id === undefined) {
      id = this.ensureSeries(metric, tagSet, sorted);
      this.seriesCache.set(key, id);
    }
    return id;
  }

  /**
   * Writes one point or many. An array is written in a single transaction.
   * Writing a point that already exists (same series and ts) overwrites its value.
   *
   * @returns the number of points written
   */
  write(points: PointInput | readonly PointInput[]): number {
    const batch = Array.isArray(points) ? points : [points as PointInput];
    return this.withCacheRollback(() => this.writeBatch(batch));
  }

  /**
   * Writes samples to one series (by id) in a single transaction. Faster than
   * `write()` when you already know the series.
   */
  writeSeries(seriesId: number, samples: readonly Sample[]): number {
    if (!Number.isSafeInteger(seriesId)) throw new TypeError('seriesId must be an integer');
    return this.writeSeriesBatch(seriesId, samples);
  }

  // =========================================================================
  // Finding series and discovery
  // =========================================================================

  /** Lists the series matching a selector, ordered by metric and tag set. */
  findSeries(selector: SeriesSelector = {}): SeriesInfo[] {
    const p = new Params();
    const rows = this.all<SeriesRow>(
      `SELECT s.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet
       FROM series s WHERE ${selectorCondition(selector, p)}
       ORDER BY s.metric, s.tag_set`,
      p,
    );
    return rows.map(seriesInfo);
  }

  /** Lists all metrics with their number of series. */
  metrics(): MetricInfo[] {
    return this.all<MetricInfo>('SELECT metric, COUNT(*) AS seriesCount FROM series GROUP BY metric ORDER BY metric', new Params());
  }

  /** Lists the tag keys in use (optionally only for one metric). */
  tagKeys(metric?: string): string[] {
    const p = new Params();
    const where = metric === undefined ? '' : `WHERE s.metric = ${p.add(metric)}`;
    return this.all<{ key: string }>(
      `SELECT DISTINCT t.key AS key FROM series s JOIN series_tag t ON t.series_id = s.series_id ${where} ORDER BY t.key`,
      p,
    ).map((r) => r.key);
  }

  /** Lists the values of a tag key, with their number of series (optionally only for one metric). */
  tagValues(key: string, metric?: string): TagValueInfo[] {
    const p = new Params();
    const metricCond = metric === undefined ? '' : `AND s.metric = ${p.add(metric)}`;
    return this.all<TagValueInfo>(
      `SELECT t.value AS value, COUNT(*) AS seriesCount
       FROM series s JOIN series_tag t ON t.series_id = s.series_id
       WHERE t.key = ${p.add(key)} ${metricCond}
       GROUP BY t.value ORDER BY t.value`,
      p,
    );
  }

  // =========================================================================
  // Queries
  // =========================================================================

  /** Raw points in a time range, per series. */
  raw(q: RawQuery): SeriesPoints[] {
    const p = new Params();
    const { from, to } = range(q);
    const dir = q.order === 'desc' ? 'DESC' : 'ASC';
    const where = [selectorCondition(q, p), `p.ts >= ${p.add(from)}`, `p.ts < ${p.add(to)}`, ...valueConditions(q.value, p)];
    const rows = this.all<SeriesRow & Point>(
      `SELECT s.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet, p.ts AS ts, p.value AS value
       FROM series s JOIN point p ON p.series_id = s.series_id
       WHERE ${where.join(' AND ')}
       ORDER BY s.metric, s.tag_set, p.ts ${dir}`,
      p,
    );
    return groupSeries(rows, (r) => ({ ts: r.ts, value: r.value })).map(([info, points]) => ({ ...info, points }));
  }

  /** The latest point of each series (or the latest before `before`). */
  latest(q: LatestQuery = {}): LatestPoint[] {
    const p = new Params();
    const before = q.before === undefined ? '' : `AND ts < ${p.add(toMs(q.before, 'before'))}`;
    const rows = this.all<SeriesRow & Point>(
      `SELECT s.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet, p.ts AS ts, p.value AS value
       FROM series s
       JOIN point p ON p.series_id = s.series_id
                   AND p.ts = (SELECT MAX(ts) FROM point WHERE series_id = s.series_id ${before})
       WHERE ${selectorCondition(q, p)}
       ORDER BY s.metric, s.tag_set`,
      p,
    );
    return rows.map((r) => ({ ...seriesInfo(r), ts: r.ts, value: r.value }));
  }

  /** count / sum / mean / min / max / first / last over the whole range, one row per series. */
  aggregate(q: AggregateQuery): SeriesAggregate[] {
    return this.aggregateQuery(q, {}).map((r) => ({ ...seriesInfo(r), ...aggregates(r) }));
  }

  /** Like `aggregate()`, but merges series that share the same value(s) of the `groupBy` tag(s). */
  aggregateBy(q: GroupedAggregateQuery): GroupAggregate[] {
    const keys = groupKeys(q.groupBy);
    return this.aggregateQuery(q, { groupBy: keys }).map((r) => ({ group: groupOf(r, keys), ...aggregates(r) }));
  }

  /** Aggregates per time bucket, per series (the classic `GROUP BY time(1h)`), with optional gap filling. */
  window(q: WindowQuery): SeriesBuckets[] {
    const bucket = windowBucket(q);
    const fill = validateFill(q.fill);
    const { from, to } = range(q);
    if (fill !== 'none') assertFillable(from, to, bucket);

    const rows = this.aggregateQuery(q, { bucket: (col, p) => bucketExpr(col, p.add(bucket)) });
    const groups = groupSeries(rows, bucketRow);
    if (fill === 'none') return groups.map(([info, buckets]) => ({ ...info, buckets }));

    // With gap filling every selected series gets rows, even without data in the range.
    const byId = new Map(groups.map(([info, buckets]) => [info.seriesId, buckets]));
    return this.findSeries(q).map((info) => ({ ...info, buckets: fillBuckets(byId.get(info.seriesId) ?? [], from, to, bucket, fill) }));
  }

  /**
   * Aggregates per time bucket, merging series that share the same value(s) of
   * the `groupBy` tag(s), e.g. mean temperature per room per hour.
   * Series that lack a `groupBy` tag are left out.
   */
  windowBy(q: GroupedWindowQuery): GroupBuckets[] {
    const keys = groupKeys(q.groupBy);
    const bucket = windowBucket(q);
    const fill = validateFill(q.fill);
    const { from, to } = range(q);
    if (fill !== 'none') assertFillable(from, to, bucket);

    const rows = this.aggregateQuery(q, { groupBy: keys, bucket: (col, p) => bucketExpr(col, p.add(bucket)) });
    const out: GroupBuckets[] = [];
    let id: string | undefined;
    for (const r of rows) {
      const rid = JSON.stringify(keys.map((_, i) => r[`g${i}`]));
      if (rid !== id) {
        out.push({ group: groupOf(r, keys), buckets: [] });
        id = rid;
      }
      out[out.length - 1]!.buckets.push(bucketRow(r));
    }
    if (fill !== 'none') for (const g of out) g.buckets = fillBuckets(g.buckets, from, to, bucket, fill);
    return out;
  }

  /** The top (or bottom) `limit` series ranked by an aggregate, e.g. the 3 warmest sensors. */
  top(q: TopQuery): SeriesAggregate[] {
    if (!AGGREGATE_FIELDS.includes(q.by)) throw new TypeError(`by must be one of ${AGGREGATE_FIELDS.join(', ')}`);
    if (!Number.isSafeInteger(q.limit) || q.limit < 0) throw new TypeError('limit must be a non-negative integer');
    const dir = q.order === 'asc' ? 'ASC' : 'DESC';
    return this.aggregateQuery(q, { orderBy: `"${q.by}" ${dir}, s.metric, s.tag_set`, limit: q.limit }).map((r) => ({
      ...seriesInfo(r),
      ...aggregates(r),
    }));
  }

  /**
   * Aggregates per calendar day / week / month / year, in UTC or local time,
   * per series.
   */
  calendar(q: CalendarQuery): SeriesCalendar[] {
    const unit = CALENDAR[q.unit];
    if (!unit) throw new TypeError(`unit must be one of ${Object.keys(CALENDAR).join(', ')}`);
    if (q.timezone !== undefined && q.timezone !== 'utc' && q.timezone !== 'local') throw new TypeError("timezone must be 'utc' or 'local'");
    const local = q.timezone === 'local';
    const [periodOf, suffix] = unit;
    const period = (col: string) => periodOf(`${col} / 1000.0, 'unixepoch'${local ? ", 'localtime'" : ''}`);

    const rows = this.aggregateQuery(q, {
      bucket: (col) => period(col),
      // A function of the grouped expression, so it is the same for the whole group.
      extra: (col) => `unixepoch(${period(col)} || '${suffix}'${local ? ", 'utc'" : ''}) * 1000 AS start`,
    });
    return groupSeries(rows, (r): CalendarRow => ({ period: r.bkt as string, start: r.start as number, ...aggregates(r) })).map(
      ([info, periods]) => ({ ...info, periods }),
    );
  }

  /**
   * Increase per bucket for counters (energy meter, bytes sent): the last value
   * of each bucket minus the last value of the previous bucket with data.
   */
  delta(q: DeltaQuery): SeriesDeltas[] {
    const p = new Params();
    const bucket = parseDuration(q.bucket, 'bucket');
    const { from, to } = range(q);
    const reset = q.counterReset !== false;
    const rows = this.all<SeriesRow & { bucket: number; last: number; rawDelta: number | null }>(
      `WITH lb AS (
         SELECT p.series_id, ${bucketExpr('p.ts', p.add(bucket))} AS bkt, last(p.value, p.ts) AS last
         FROM series s JOIN point p ON p.series_id = s.series_id
         WHERE ${selectorCondition(q, p)} AND p.ts >= ${p.add(from)} AND p.ts < ${p.add(to)}
         GROUP BY p.series_id, bkt
       )
       SELECT lb.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet, lb.bkt AS bucket, lb.last AS last,
              lb.last - LAG(lb.last) OVER (PARTITION BY lb.series_id ORDER BY lb.bkt) AS rawDelta
       FROM lb JOIN series s ON s.series_id = lb.series_id
       ORDER BY s.metric, s.tag_set, lb.bkt`,
      p,
    );
    const perSecond = bucket / 1000;
    return groupSeries(rows, (r) => {
      const delta = r.rawDelta !== null && reset && r.rawDelta < 0 ? r.last : r.rawDelta;
      return { bucket: r.bucket, last: r.last, delta, rate: delta === null ? null : delta / perSecond };
    }).map(([info, buckets]) => ({ ...info, buckets }));
  }

  /**
   * Area under the curve per bucket (trapezoidal rule), e.g. power → energy:
   * `integral({ metric: 'power', bucket: '1h', unit: '1h', ... })` gives Wh
   * per hour from W readings. See `Interpolation` for how lines between
   * buckets are handled. Only series with points in (or, with `'linear'`,
   * around) the range are returned.
   */
  integral(q: IntegralQuery): SeriesIntegrals[] {
    const bucket = windowBucket(q);
    const unit = q.unit === undefined ? 1000 : parseDuration(q.unit, 'unit');
    const interpolate = q.interpolate ?? 'linear';
    if (interpolate !== 'linear' && interpolate !== 'none') throw new TypeError("interpolate must be 'linear' or 'none'");
    const source = q.source ?? 'raw';
    if (source !== 'raw' && source !== 'rollup') throw new TypeError("source must be 'raw' or 'rollup'");
    let { from, to } = range(q);
    // The rollup holds whole hours: the range covers the hours that start in it.
    if (source === 'rollup') [from, to] = [ceilTo(from, HOUR_MS), ceilTo(to, HOUR_MS)];

    const chunks = this.integralChunks(q, source, from, to, bucket);
    const linear = interpolate === 'linear';
    const opts = { bucket, unit, from, to, linear };
    const out: SeriesIntegrals[] = [];
    const push = (info: SeriesInfo, buckets: IntegralRow[]) => {
      if (buckets.length) out.push({ ...info, buckets });
    };

    if (!linear) {
      for (const [info, cs] of groupSeries(chunks, chunk)) push(info, integrate(cs, opts));
      return out;
    }
    // Linear: every selected series, as one with no points in the range can
    // still lie on a line across it. Their order defines the output order.
    const byId = new Map<number, Chunk[]>();
    for (const [info, cs] of groupSeries(chunks, chunk)) byId.set(info.seriesId, cs);
    for (const n of this.integralNeighbours(q, source, from, to)) {
      const before = n.beforeTs === null ? undefined : { ts: n.beforeTs, value: n.beforeValue! };
      const after = n.afterTs === null ? undefined : { ts: n.afterTs, value: n.afterValue! };
      push(seriesInfo(n), integrate(byId.get(n.seriesId) ?? [], { ...opts, before, after }));
    }
    return out;
  }

  /**
   * Moving aggregates over a trailing time window, evaluated at every raw
   * point. Points before `from` (within one window) are included in the
   * window, so the first results are complete too.
   */
  moving(q: MovingQuery): SeriesMoving[] {
    const p = new Params();
    const win = parseDuration(q.window, 'window');
    const { from, to } = range(q);
    const rows = this.all<SeriesRow & MovingRow>(
      `SELECT * FROM (
         SELECT s.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet, p.ts AS ts, p.value AS value,
                COUNT(*) OVER w AS count, AVG(p.value) OVER w AS mean, MIN(p.value) OVER w AS min, MAX(p.value) OVER w AS max
         FROM series s JOIN point p ON p.series_id = s.series_id
         WHERE ${selectorCondition(q, p)} AND p.ts >= ${p.add(from - win)} AND p.ts < ${p.add(to)}
         WINDOW w AS (PARTITION BY p.series_id ORDER BY p.ts RANGE BETWEEN ${win} PRECEDING AND CURRENT ROW)
       )
       WHERE ts >= ${p.add(from)}
       ORDER BY metric, tagSet, ts`,
      p,
    );
    return groupSeries(rows, (r): MovingRow => ({ ts: r.ts, value: r.value, count: r.count, mean: r.mean, min: r.min, max: r.max })).map(
      ([info, points]) => ({ ...info, points }),
    );
  }

  // =========================================================================
  // Rollup, retention and deletion
  // =========================================================================

  /**
   * (Re)computes the hourly rollup for whole hours in [from, to). Idempotent:
   * run it periodically (e.g. every few minutes for the current and previous
   * hour). Query it with `source: 'rollup'`.
   *
   * @returns the number of hourly rows written
   */
  rollup(o: RollupOptions): number {
    const p = new Params();
    const from = floorTo(toMs(o.from, 'from'), HOUR_MS);
    const to = ceilTo(o.to === undefined ? Date.now() : toMs(o.to, 'to'), HOUR_MS);
    return this.exec(
      `INSERT INTO point_1h (series_id, bucket, cnt, sum, min, max, first_ts, first, last_ts, last, integral)
       SELECT p.series_id, ${bucketExpr('p.ts', String(HOUR_MS))} AS bkt,
              COUNT(*), SUM(p.value), MIN(p.value), MAX(p.value),
              MIN(p.ts), first(p.value, p.ts), MAX(p.ts), last(p.value, p.ts), trapezoids(p.value, p.ts)
       FROM series s JOIN point p ON p.series_id = s.series_id
       WHERE ${selectorCondition(o, p)} AND p.ts >= ${p.add(from)} AND p.ts < ${p.add(to)}
       GROUP BY p.series_id, bkt
       ON CONFLICT (series_id, bucket) DO UPDATE SET
         cnt = excluded.cnt, sum = excluded.sum, min = excluded.min, max = excluded.max,
         first_ts = excluded.first_ts, first = excluded.first,
         last_ts = excluded.last_ts, last = excluded.last, integral = excluded.integral`,
      p,
    );
  }

  /**
   * Deletes old raw points and/or rollups, then (by default) series without
   * any data left. Deletes run per series, which keeps each transaction short.
   */
  applyRetention(o: RetentionOptions): RetentionResult {
    const ids = this.all<{ id: number }>('SELECT series_id AS id FROM series', new Params()).map((r) => r.id);
    const result: RetentionResult = { points: 0, rollups: 0, series: 0 };
    if (o.rawBefore !== undefined) {
      const cutoff = toMs(o.rawBefore, 'rawBefore');
      const del = this.stmt('DELETE FROM point WHERE series_id = ? AND ts < ?');
      for (const id of ids) result.points += Number(del.run(id, cutoff).changes);
    }
    if (o.rollupBefore !== undefined) {
      const cutoff = toMs(o.rollupBefore, 'rollupBefore');
      const del = this.stmt('DELETE FROM point_1h WHERE series_id = ? AND bucket < ?');
      for (const id of ids) result.rollups += Number(del.run(id, cutoff).changes);
    }
    if (o.pruneSeries !== false) result.series = this.pruneSeries();
    return result;
  }

  /** Deletes series that have no raw points and no rollups. */
  pruneSeries(): number {
    const n = this.exec(
      `DELETE FROM series
       WHERE NOT EXISTS (SELECT 1 FROM point    p WHERE p.series_id = series.series_id)
         AND NOT EXISTS (SELECT 1 FROM point_1h r WHERE r.series_id = series.series_id)`,
      new Params(),
    );
    if (n > 0) this.seriesCache.clear();
    return n;
  }

  /** Deletes raw points of the selected series in [from, to). */
  deletePoints(q: RangeQuery): number {
    const p = new Params();
    const { from, to } = range(q);
    return this.exec(
      `DELETE FROM point
       WHERE series_id IN (SELECT s.series_id FROM series s WHERE ${selectorCondition(q, p)})
         AND ts >= ${p.add(from)} AND ts < ${p.add(to)}`,
      p,
    );
  }

  /**
   * Deletes the selected series with all their points, rollups and tags.
   * An empty selector is rejected; use `{ seriesId: [...] }` or a metric.
   */
  deleteSeries(selector: SeriesSelector): number {
    if (isEmptySelector(selector)) throw new Error('deleteSeries: refusing to delete all series; pass a metric, tags or seriesId');
    const p = new Params();
    const n = this.exec(`DELETE FROM series WHERE series_id IN (SELECT s.series_id FROM series s WHERE ${selectorCondition(selector, p)})`, p);
    if (n > 0) this.seriesCache.clear();
    return n;
  }

  /**
   * Forgets cached series ids. Only needed when another connection deletes
   * series that this instance has written to.
   */
  clearSeriesCache(): void {
    this.seriesCache.clear();
  }

  // =========================================================================
  // Internals
  // =========================================================================

  /**
   * node:sqlite has no transaction helper. Savepoints work both as a top-level
   * transaction and nested inside one (including a transaction the caller
   * started on a connection passed to the constructor).
   */
  private inTransaction<T>(fn: () => T): T {
    const name = `iridium_${this.transactionDepth}`;
    this.sqlite.exec(`SAVEPOINT ${name}`);
    this.transactionDepth++;
    try {
      const result = fn();
      if (result instanceof Promise) throw new TypeError('transaction functions must be synchronous');
      this.sqlite.exec(`RELEASE ${name}`);
      return result;
    } catch (err) {
      try {
        this.sqlite.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      } catch {
        // SQLite may already have rolled back the whole transaction (e.g. disk full).
      }
      throw err;
    } finally {
      this.transactionDepth--;
    }
  }

  /**
   * Series created inside a transaction that rolls back no longer exist, so
   * their cached ids are removed. Ids are only ever appended to the cache, so
   * the new ones are the entries past the old size.
   */
  private withCacheRollback<T>(fn: () => T): T {
    const before = this.seriesCache.size;
    try {
      return fn();
    } catch (err) {
      if (this.seriesCache.size > before) {
        [...this.seriesCache.keys()].slice(before).forEach((k) => this.seriesCache.delete(k));
      }
      throw err;
    }
  }

  private stmt(sql: string): Statement {
    let s = this.statements.get(sql);
    if (s) {
      // Keep recently used statements at the end (LRU).
      this.statements.delete(sql);
    } else {
      s = this.sqlite.prepare(sql);
      if (this.statements.size >= this.statementCacheSize) {
        const oldest = this.statements.keys().next().value;
        if (oldest !== undefined) this.statements.delete(oldest);
      }
    }
    this.statements.set(sql, s);
    return s;
  }

  private all<T>(sql: string, p: Params): T[] {
    return this.stmt(sql).all(p.values) as T[];
  }

  /** Runs a statement and returns the number of changed rows. */
  private exec(sql: string, p: Params): number {
    return Number(this.stmt(sql).run(p.values).changes);
  }

  /** Per series, the chunks `integrate()` works on: raw buckets, or rollup hours. Sorted by time. */
  private integralChunks(q: IntegralQuery, source: 'raw' | 'rollup', from: number, to: number, bucket: number): (SeriesRow & Chunk)[] {
    const p = new Params();
    const cols = 's.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet';
    if (source === 'rollup') {
      return this.all(
        `SELECT ${cols}, r.cnt AS count, r.integral AS area, r.first_ts AS firstTs, r.first AS first, r.last_ts AS lastTs, r.last AS last
         FROM series s JOIN point_1h r ON r.series_id = s.series_id
         WHERE ${selectorCondition(q, p)} AND r.bucket >= ${p.add(from)} AND r.bucket < ${p.add(to)}
         ORDER BY s.metric, s.tag_set, r.bucket`,
        p,
      );
    }
    return this.all(
      `SELECT ${cols}, c.count, c.area, c.firstTs, c.first, c.lastTs, c.last
       FROM (
         SELECT p.series_id, ${bucketExpr('p.ts', p.add(bucket))} AS bkt, COUNT(*) AS count, trapezoids(p.value, p.ts) AS area,
                MIN(p.ts) AS firstTs, first(p.value, p.ts) AS first, MAX(p.ts) AS lastTs, last(p.value, p.ts) AS last
         FROM point p
         WHERE p.series_id IN (SELECT s.series_id FROM series s WHERE ${selectorCondition(q, p)})
           AND p.ts >= ${p.add(from)} AND p.ts < ${p.add(to)}
         GROUP BY p.series_id, bkt
       ) c JOIN series s ON s.series_id = c.series_id
       ORDER BY s.metric, s.tag_set, c.firstTs`,
      p,
    );
  }

  /** Every selected series with its nearest point before `from` and at or after `to`, if any. */
  private integralNeighbours(q: IntegralQuery, source: 'raw' | 'rollup', from: number, to: number) {
    const p = new Params();
    const [table, key, beforeTs, beforeValue, afterTs, afterValue] =
      source === 'rollup' ? ['point_1h', 'bucket', 'last_ts', 'last', 'first_ts', 'first'] : ['point', 'ts', 'ts', 'value', 'ts', 'value'];
    return this.all<SeriesRow & { beforeTs: number | null; beforeValue: number | null; afterTs: number | null; afterValue: number | null }>(
      `SELECT s.series_id AS seriesId, s.metric AS metric, s.tag_set AS tagSet,
              b.${beforeTs} AS beforeTs, b.${beforeValue} AS beforeValue, a.${afterTs} AS afterTs, a.${afterValue} AS afterValue
       FROM series s
       LEFT JOIN ${table} b ON b.series_id = s.series_id
                         AND b.${key} = (SELECT MAX(${key}) FROM ${table} WHERE series_id = s.series_id AND ${key} < ${p.add(from)})
       LEFT JOIN ${table} a ON a.series_id = s.series_id
                         AND a.${key} = (SELECT MIN(${key}) FROM ${table} WHERE series_id = s.series_id AND ${key} >= ${p.add(to)})
       WHERE ${selectorCondition(q, p)}
       ORDER BY s.metric, s.tag_set`,
      p,
    );
  }

  /**
   * The shared aggregate query: one row per series (or per tag group), and
   * optionally per bucket.
   */
  private aggregateQuery(
    q: AggregateQuery,
    o: {
      bucket?: (col: string, p: Params) => string;
      extra?: (col: string) => string;
      groupBy?: readonly string[];
      orderBy?: string;
      limit?: number;
    },
  ): Record<string, unknown>[] {
    const source = q.source ?? 'raw';
    const src = SOURCES[source];
    if (!src) throw new TypeError("source must be 'raw' or 'rollup'");
    if (source === 'rollup' && q.value !== undefined) throw new TypeError("a value filter is not supported with source: 'rollup'");

    const p = new Params();
    const { from, to } = range(q);
    const col = `p.${src.ts}`;
    const keys = o.groupBy;

    const joins = keys ? keys.map((k, i) => `JOIN series_tag g${i} ON g${i}.series_id = s.series_id AND g${i}.key = ${p.add(k)}`).join('\n') : '';
    const select = keys ? keys.map((_, i) => `g${i}.value AS g${i}`) : ['s.series_id AS seriesId', 's.metric AS metric', 's.tag_set AS tagSet'];
    const groupBy = keys ? keys.map((_, i) => `g${i}.value`) : ['p.series_id'];
    const orderBy = keys ? keys.map((_, i) => `g${i}`) : ['s.metric', 's.tag_set'];
    if (o.bucket) {
      select.push(`${o.bucket(col, p)} AS bkt`);
      groupBy.push('bkt');
      orderBy.push('bkt');
    }
    if (o.extra) select.push(o.extra(col));
    const where = [selectorCondition(q, p), `${col} >= ${p.add(from)}`, `${col} < ${p.add(to)}`, ...valueConditions(q.value, p)];

    const sql = `SELECT ${select.join(', ')}, ${src.aggregates}
      FROM series s
      ${joins}
      JOIN ${src.table} p ON p.series_id = s.series_id
      WHERE ${where.join(' AND ')}
      GROUP BY ${groupBy.join(', ')}
      ORDER BY ${o.orderBy ?? orderBy.join(', ')}${o.limit !== undefined ? ` LIMIT ${p.add(o.limit)}` : ''}`;
    return this.all(sql, p);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function range(q: RangeQuery): { from: number; to: number } {
  return { from: toMs(q.from, 'from'), to: toMs(q.to, 'to') };
}

function chunk(r: SeriesRow & Chunk): Chunk {
  return { count: r.count, area: r.area, firstTs: r.firstTs, first: r.first, lastTs: r.lastTs, last: r.last };
}

function windowBucket(q: Pick<WindowQuery, 'bucket' | 'source'>): number {
  const bucket = parseDuration(q.bucket, 'bucket');
  if (q.source === 'rollup' && bucket % HOUR_MS !== 0) {
    throw new RangeError("with source: 'rollup' the bucket must be a multiple of one hour");
  }
  return bucket;
}

function groupKeys(groupBy: string | readonly string[]): string[] {
  const keys = typeof groupBy === 'string' ? [groupBy] : [...groupBy];
  if (keys.length === 0) throw new TypeError('groupBy needs at least one tag key');
  keys.forEach((k) => assertNonEmptyString(k, 'groupBy key'));
  if (new Set(keys).size !== keys.length) throw new TypeError('groupBy keys must be unique');
  return keys;
}

function groupOf(r: Record<string, unknown>, keys: readonly string[]): Record<string, string> {
  const group: Record<string, string> = {};
  keys.forEach((k, i) => (group[k] = r[`g${i}`] as string));
  return group;
}

function seriesInfo(r: SeriesRow | Record<string, unknown>): SeriesInfo {
  const row = r as SeriesRow;
  return { seriesId: row.seriesId, metric: row.metric, tags: parseTagSet(row.tagSet), tagSet: row.tagSet };
}

function aggregates(r: Record<string, unknown>): Aggregates {
  return {
    count: r.count as number,
    sum: r.sum as number,
    mean: r.mean as number,
    min: r.min as number,
    max: r.max as number,
    first: r.first as number,
    last: r.last as number,
    firstTs: r.firstTs as number,
    lastTs: r.lastTs as number,
  };
}

function bucketRow(r: Record<string, unknown>): BucketRow {
  return { bucket: r.bkt as number, ...aggregates(r) };
}

/** Splits rows ordered by series into [series, mapped rows] pairs. */
function groupSeries<R, T>(rows: readonly R[], map: (r: R) => T): [SeriesInfo, T[]][] {
  const out: [SeriesInfo, T[]][] = [];
  let last: [SeriesInfo, T[]] | undefined;
  for (const r of rows) {
    const id = (r as SeriesRow).seriesId;
    if (!last || last[0].seriesId !== id) {
      last = [seriesInfo(r as SeriesRow), []];
      out.push(last);
    }
    last[1].push(map(r));
  }
  return out;
}

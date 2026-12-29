/** A point in time: epoch milliseconds (UTC) or a `Date`. */
export type Timestamp = number | Date;

/**
 * A length of time: milliseconds, or a string such as `'500ms'`, `'30s'`,
 * `'15m'`, `'1h'`, `'1d'` or `'1w'`.
 */
export type Duration = number | string;

/** Tag values are stored as text; numbers and booleans are converted with `String()`. */
export type TagValue = string | number | boolean;

/** The filterable fields of a series, e.g. `{ site: 'gent', room: 'kitchen' }`. */
export type Tags = Readonly<Record<string, TagValue>>;

/**
 * A condition on one tag:
 *
 * - `'kitchen'`                       tag equals the value
 * - `['kitchen', 'living']`           tag is one of the values (OR / IN)
 * - `null`                            tag is absent
 * - `{ ne: 'garage' }`                tag is not the value (or is absent)
 * - `{ notIn: ['garage', 'attic'] }`  tag is none of the values (or is absent)
 * - `{ exists: true }`                tag is present, with any value
 *
 * The keys of the object form can be combined; they are ANDed.
 */
export type TagCondition =
  | TagValue
  | readonly TagValue[]
  | null
  | {
      readonly eq?: TagValue;
      readonly ne?: TagValue;
      readonly in?: readonly TagValue[];
      readonly notIn?: readonly TagValue[];
      readonly exists?: boolean;
    };

/** Tag filter: every condition must match (AND). */
export type TagFilter = Readonly<Record<string, TagCondition>>;

/**
 * Selects series. All given criteria must match. An empty selector selects
 * every series in the database.
 */
export interface SeriesSelector {
  /** Metric name, e.g. `'temperature'`. */
  metric?: string;
  /** Tag filter, e.g. `{ site: 'gent', room: ['kitchen', 'living'] }`. */
  where?: TagFilter;
  /** One or more series ids, e.g. from `seriesId()` or `findSeries()`. */
  seriesId?: number | readonly number[];
}

/** Identifies a series in query results. */
export interface SeriesInfo {
  seriesId: number;
  metric: string;
  tags: Record<string, string>;
  /** Canonical tag string: keys sorted, `'k1=v1,k2=v2'`. */
  tagSet: string;
}

export interface PointInput {
  metric: string;
  tags?: Tags;
  ts: Timestamp;
  value: number;
}

export interface Point {
  ts: number;
  value: number;
}

/** A sample for `writeSeries()`: `{ ts, value }` or a `[ts, value]` tuple. */
export type Sample = { ts: Timestamp; value: number } | readonly [Timestamp, number];

/** Filter on the value itself. All given bounds must hold. */
export interface ValueFilter {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
}

/**
 * Where aggregates are computed from:
 * - `'raw'`    the raw points (default)
 * - `'rollup'` the hourly rollup table, filled by `rollup()`; much faster over
 *   long ranges. Buckets must then be a multiple of one hour.
 */
export type Source = 'raw' | 'rollup';

/**
 * How empty buckets are handled in `window()`:
 * - `'none'`     empty buckets are left out (default)
 * - `'null'`     a row with `null` values
 * - `'previous'` carry the previous bucket's values forward (LOCF)
 * - `'zero'`     a row with `0` values
 * - a number     a row with that value
 *
 * Filled rows always have `count: 0`.
 */
export type Fill = 'none' | 'null' | 'previous' | 'zero' | number;

export interface Aggregates {
  count: number;
  sum: number;
  mean: number;
  min: number;
  max: number;
  /** Value at the earliest timestamp. */
  first: number;
  /** Value at the latest timestamp. */
  last: number;
  /** Earliest timestamp. */
  firstTs: number;
  /** Latest timestamp. */
  lastTs: number;
}

export type AggregateField = 'count' | 'sum' | 'mean' | 'min' | 'max' | 'first' | 'last';

/** One time bucket. Values are `null` only in rows produced by `fill: 'null'` (or `'previous'` before the first data). */
export interface BucketRow {
  /** Start of the bucket, epoch ms UTC. */
  bucket: number;
  count: number;
  sum: number | null;
  mean: number | null;
  min: number | null;
  max: number | null;
  first: number | null;
  last: number | null;
  firstTs: number | null;
  lastTs: number | null;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Time range, half-open: `from <= ts < to`. */
export interface RangeQuery extends SeriesSelector {
  from: Timestamp;
  to: Timestamp;
}

export interface RawQuery extends RangeQuery {
  value?: ValueFilter;
  /** Sort order of the points within each series. Default `'asc'`. */
  order?: 'asc' | 'desc';
}

export interface AggregateQuery extends RangeQuery {
  /** Default `'raw'`. */
  source?: Source;
  /** Only aggregate points whose value matches (raw source only). */
  value?: ValueFilter;
}

export interface GroupedAggregateQuery extends AggregateQuery {
  /** Tag key(s) to group by, merging all series with the same tag value(s). */
  groupBy: string | readonly string[];
}

export interface WindowQuery extends AggregateQuery {
  /** Bucket size, e.g. `'1h'` or `3_600_000`. Buckets are aligned to the Unix epoch (UTC). */
  bucket: Duration;
  /** Default `'none'`. */
  fill?: Fill;
}

export interface GroupedWindowQuery extends WindowQuery {
  groupBy: string | readonly string[];
}

export interface TopQuery extends AggregateQuery {
  /** The aggregate to rank by. */
  by: AggregateField;
  /** Number of series to return. */
  limit: number;
  /** Default `'desc'` (highest first). */
  order?: 'asc' | 'desc';
}

export type CalendarUnit = 'day' | 'week' | 'month' | 'year';

export interface CalendarQuery extends AggregateQuery {
  unit: CalendarUnit;
  /**
   * `'utc'` (default) or `'local'`, the time zone of the machine running the
   * process. Weeks start on Monday.
   */
  timezone?: 'utc' | 'local';
}

export interface DeltaQuery extends RangeQuery {
  bucket: Duration;
  /**
   * Treat a decrease as a counter reset (the new value is then the delta).
   * Default `true`. Set to `false` to get negative deltas instead.
   */
  counterReset?: boolean;
}

/**
 * How `integral()` treats the line between two points that lie in different
 * buckets (or on either side of `from` / `to`):
 * - `'linear'` the line is split at the bucket edge, and each bucket gets its
 *   part (default). Buckets then add up to the integral over the whole range,
 *   also across separate queries, and a bucket inside a gap gets its share.
 * - `'none'`   only lines between points in the same bucket count, as in
 *   Flux `integral()` without interpolation.
 */
export type Interpolation = 'linear' | 'none';

export interface IntegralQuery extends RangeQuery {
  /** Bucket size, e.g. `'1h'`. Buckets are aligned to the Unix epoch (UTC). */
  bucket: Duration;
  /** Time unit of the result: value × unit. Default `'1s'`, e.g. W → J; use `'1h'` for W → Wh. */
  unit?: Duration;
  /** Default `'linear'`. */
  interpolate?: Interpolation;
  /**
   * Default `'raw'`. With `'rollup'`, `from` and `to` are rounded up to whole
   * hours and the bucket must be a multiple of one hour.
   */
  source?: Source;
}

export interface MovingQuery extends RangeQuery {
  /** Size of the trailing time window, e.g. `'15m'`. */
  window: Duration;
}

export interface LatestQuery extends SeriesSelector {
  /** Return the latest point strictly before this time instead of the latest overall. */
  before?: Timestamp;
}

export interface RollupOptions extends SeriesSelector {
  /** Start of the range to (re)compute; rounded down to the hour. */
  from: Timestamp;
  /** End of the range; rounded up to the hour. Default: now. */
  to?: Timestamp;
}

export interface RetentionOptions {
  /** Delete raw points older than this. */
  rawBefore?: Timestamp;
  /** Delete hourly rollups older than this. */
  rollupBefore?: Timestamp;
  /** Delete series that have no raw points and no rollups left. Default `true`. */
  pruneSeries?: boolean;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface SeriesPoints extends SeriesInfo {
  points: Point[];
}

export interface SeriesAggregate extends SeriesInfo, Aggregates {}

export interface GroupAggregate extends Aggregates {
  /** The tag value(s) of the group, keyed by tag key. */
  group: Record<string, string>;
}

export interface SeriesBuckets extends SeriesInfo {
  buckets: BucketRow[];
}

export interface GroupBuckets {
  group: Record<string, string>;
  buckets: BucketRow[];
}

export interface LatestPoint extends SeriesInfo, Point {}

export interface DeltaRow {
  bucket: number;
  /** Last value in the bucket. */
  last: number;
  /** Increase since the previous bucket with data; `null` for the first bucket. */
  delta: number | null;
  /** `delta` per second of bucket size. */
  rate: number | null;
}

export interface SeriesDeltas extends SeriesInfo {
  buckets: DeltaRow[];
}

export interface IntegralRow {
  bucket: number;
  /** Area under the line through the points (trapezoidal rule), in value × unit. */
  integral: number;
  /** Points in the bucket; `0` for a bucket that only lies on a line across a gap. */
  count: number;
}

export interface SeriesIntegrals extends SeriesInfo {
  buckets: IntegralRow[];
}

export interface MovingRow extends Point {
  /** Aggregates over the trailing window ending at (and including) this point. */
  count: number;
  mean: number;
  min: number;
  max: number;
}

export interface SeriesMoving extends SeriesInfo {
  points: MovingRow[];
}

export interface CalendarRow extends Aggregates {
  /** `'2026-11-05'` (day, and week: the Monday), `'2026-11'` (month), `'2026'` (year). */
  period: string;
  /** Start of the period, epoch ms. */
  start: number;
}

export interface SeriesCalendar extends SeriesInfo {
  periods: CalendarRow[];
}

export interface RetentionResult {
  points: number;
  rollups: number;
  series: number;
}

export interface MetricInfo {
  metric: string;
  seriesCount: number;
}

export interface TagValueInfo {
  value: string;
  seriesCount: number;
}

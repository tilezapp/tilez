# iridium-ts

A time-series database for Node.js, stored in a single SQLite file.

- **Series** = one metric + a fixed set of tags, e.g. `temperature {site=gent, room=kitchen}`
- **Points** = (timestamp, value), timestamps in epoch **milliseconds, UTC**
- Filter on any tag, aggregate per time window (mean / min / max / first / last / count / sum), group across series by tag, gap filling, counter deltas, integrals (e.g. W → kWh), moving averages, calendar periods, hourly rollups and retention.

Built on Node's built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html), with no runtime dependencies; all calls are synchronous. The schema is in [docs/schema.sql](docs/schema.sql), the SQL each method is based on in [docs/queries.sql](docs/queries.sql).

Tilez Hub keeps its history in it (`apps/tilez-hub/src/logging/`). The package knows nothing of Tilez, and needs Node.js 26 or later.

## Quick start

```ts
import { TimeSeriesDB } from '@tilez/iridium-ts';

const db = new TimeSeriesDB('metrics.db'); // or ':memory:'

db.write({ metric: 'temperature', tags: { site: 'gent', room: 'kitchen' }, ts: Date.now(), value: 21.5 });

// Many points: one transaction (several 100k points/s)
db.write(readings.map((r) => ({ metric: 'temperature', tags: { site: r.site, room: r.room }, ts: r.time, value: r.temp })));

// Hourly mean/min/max/first/last per kitchen sensor, last 24 hours
const now = Date.now();
for (const s of db.window({ metric: 'temperature', where: { room: 'kitchen' }, from: now - 86_400_000, to: now, bucket: '1h' })) {
  console.log(s.tags, s.buckets.map((b) => [new Date(b.bucket).toISOString(), b.mean]));
}

db.close();
```

## Concepts

**Selecting series.** Every query takes a selector; all given parts must match:

```ts
{ metric: 'temperature' }                               // all series of a metric
{ metric: 'temperature', where: { site: 'gent' } }      // ...with a tag filter
{ seriesId: 12 }  /  { seriesId: [12, 13] }             // by id (see seriesId(), findSeries())
{}                                                      // every series
```

**Tag filters** (`where`), all conditions ANDed:

| Filter | Matches series where |
| --- | --- |
| `{ room: 'kitchen' }` | room = kitchen |
| `{ room: ['kitchen', 'living'] }` | room is kitchen or living |
| `{ room: { ne: 'garage' } }` | room is not garage (or has no room tag) |
| `{ room: { notIn: ['garage', 'attic'] } }` | room is none of these (or absent) |
| `{ room: null }` / `{ room: { exists: false } }` | has no room tag |
| `{ room: { exists: true } }` | has a room tag |

**Time ranges** are half-open: `from <= ts < to`. `from`/`to`/`ts` accept epoch ms or a `Date`.

**Durations** (`bucket`, `window`) accept ms or strings: `'500ms'`, `'30s'`, `'15m'`, `'1h'`, `'1d'`, `'1w'`. Fixed-size buckets are aligned to the Unix epoch (UTC); use `calendar()` for local days/months.

**Aggregates** returned by `aggregate`, `window`, `calendar`, ...: `count, sum, mean, min, max, first, last, firstTs, lastTs`. `first`/`last` are the values at the earliest/latest timestamp.

## API

| Method | Returns | docs/queries.sql |
| --- | --- | --- |
| `write(point \| point[])` | points written; re-writing a (series, ts) overwrites | 1 |
| `seriesId(metric, tags?)` | id of the series, created if needed (cached) | 1a, 1b |
| `writeSeries(id, [[ts, value], ...])` | fast path when you know the series | 1c |
| `findSeries(selector)` | `SeriesInfo[]` | 2 |
| `raw({ ...selector, from, to, value?, order? })` | points per series | 3 |
| `aggregate({ ...selector, from, to })` | one row of aggregates per series | 4 |
| `window({ ...selector, from, to, bucket, fill? })` | aggregates per bucket per series | 5, 8 |
| `aggregateBy` / `windowBy({ ..., groupBy })` | same, merged per tag value(s) | 6 |
| `latest({ ...selector, before? })` | latest point per series | 7 |
| `delta({ ...selector, from, to, bucket, counterReset? })` | counter increase and rate per bucket | 9 |
| `integral({ ...selector, from, to, bucket, unit?, interpolate?, source? })` | area under the curve per bucket (trapezoidal rule) | 9b |
| `moving({ ...selector, from, to, window })` | trailing-window count/mean/min/max at each point | 10 |
| `top({ ...selector, from, to, by, limit, order? })` | top N series by an aggregate | 11 |
| `value: { gt, gte, lt, lte }` option | filter on the value, e.g. threshold breaches per window | 12 |
| `calendar({ ...selector, from, to, unit, timezone? })` | per day / week / month / year, UTC or local | 13 |
| `rollup({ from, to?, ...selector })` | (re)compute the hourly rollup | 14 |
| `source: 'rollup'` option | read aggregates from the rollup | 14b |
| `applyRetention({ rawBefore?, rollupBefore?, pruneSeries? })` | delete old data and empty series | 15 |
| `metrics()`, `tagKeys(metric?)`, `tagValues(key, metric?)` | discovery, e.g. for UI dropdowns | 16 |
| `deletePoints({ ...selector, from, to })`, `deleteSeries(selector)` | delete data | |
| `transaction(fn)` | run several calls atomically (nestable, `fn` must be synchronous) | |
| `sqlite` | the underlying `node:sqlite` `DatabaseSync` connection | |

### Examples

```ts
const day = { from: Date.parse('2026-11-05T00:00Z'), to: Date.parse('2026-11-06T00:00Z') };

// Mean temperature per room per hour, merging all sensors in a room
db.windowBy({ metric: 'temperature', groupBy: 'room', bucket: '1h', ...day });

// One row per 15 minutes even without data; carry the last value forward
db.window({ seriesId: id, bucket: '15m', fill: 'previous', ...day }); // or 'null' | 'zero' | a number

// Readings above 30 °C per hour: count, first breach and peak
db.window({ metric: 'temperature', value: { gt: 30 }, bucket: '1h', ...day })
  .map((s) => s.buckets.map((b) => ({ bucket: b.bucket, count: b.count, firstBreach: b.firstTs, peak: b.max })));

// kWh used per hour from a cumulative meter (a drop is treated as a meter reset)
db.delta({ metric: 'energy', where: { meter: 'main' }, bucket: '1h', ...day });

// Wh per hour from power readings in W (unit: result in value × hours; default '1s')
db.integral({ metric: 'power', bucket: '1h', unit: '1h', ...day });

// The 3 warmest sensors today
db.top({ metric: 'temperature', by: 'mean', limit: 3, ...day });

// Daily totals in local time
db.calendar({ metric: 'energy', unit: 'day', timezone: 'local', from, to });
```

`integral()` draws a straight line between consecutive points. By default (`interpolate: 'linear'`) a line that crosses a bucket edge is split there, a bucket inside a gap gets its share, and the nearest points outside `from`/`to` are used, so the buckets add up to the integral of the whole range, also across separate queries. `interpolate: 'none'` only counts lines between points in the same bucket, as Flux does by default.

### Rollups and retention

Run `rollup()` periodically (e.g. every few minutes) over the current and previous hour. It is idempotent and works in whole hours. Then query long ranges from the rollup, and keep it longer than the raw points:

```ts
setInterval(() => db.rollup({ from: Date.now() - 2 * 3_600_000 }), 5 * 60_000);

db.window({ metric: 'temperature', bucket: '1d', source: 'rollup', from, to }); // bucket: multiple of 1h

db.applyRetention({
  rawBefore: Date.now() - 30 * 86_400_000,      // raw points: 30 days
  rollupBefore: Date.now() - 730 * 86_400_000,  // hourly rollup: 2 years
});
```

Results from the rollup are exact, not approximations: the mean is weighted by count, first/last are chosen by their own timestamps, and `integral()` joins each hour's own area to the lines between hours. With `source: 'rollup'`, `integral()` rounds `from`/`to` up to whole hours.

## Options

```ts
new TimeSeriesDB(fileOrConnection, {
  readonly: false,         // open read-only (schema must exist)
  fileMustExist: false,
  timeout: 5000,           // ms to wait for locks held by other connections
  wal: true,               // write-ahead logging: readers don't block the writer
  statementCacheSize: 200, // prepared statements kept for reuse
});
```

You can pass an existing `DatabaseSync`; the schema and the `first(value, ts)` / `last(value, ts)` / `trapezoids(value, ts)` SQL aggregates are installed on it, and `close()` leaves it open. If that connection is read-only, pass `readonly: true` so the schema isn't created. Library calls join a transaction you started on it yourself.

## Notes

- Tag values are stored as strings (`1` → `'1'`, `true` → `'true'`).
- The canonical tag set is `k1=v1,k2=v2` with keys sorted; `\`, `,` and `=` are escaped with a backslash. It matches what `docs/queries.sql` 1a builds for tags without those characters.
- Series ids are cached per instance. If **another** connection deletes series this instance has written to, call `clearSeriesCache()`.
- `timezone: 'local'` uses the time zone of the machine running the process.

## Development

`pnpm vitest run packages/iridium-ts` runs the unit tests, and the parity tests that run `docs/queries.sql` against the library.

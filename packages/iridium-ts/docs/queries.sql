-- =====================================================================
--  Sample time-series queries for schema.sql
--
--  Parameters use named-parameter syntax (:name). They work as-is with
--  better-sqlite3 (pass an object) and Microsoft.Data.Sqlite (add
--  parameters named ":name" or "$name").
--
--  Conventions used below
--    :from, :to      time range in epoch ms, half-open  [from, to)
--    :bucket_ms      window size in ms (60000 = 1 min, 3600000 = 1 h)
--    :metric         metric name, e.g. 'temperature'
--    :filter         tag filter as a JSON object, e.g. '{"site":"gent","room":"kitchen"}'
--
--  Time bucketing is done with   ts - ts % :bucket_ms
--  (% truncates to whole numbers, so buckets are correct even if a driver
--  binds :bucket_ms as a float; bind it as an integer — long in .NET,
--  a plain integer number in Node — to also get INTEGER bucket values).
--
--  Aggregates:  mean() = AVG, min() = MIN, max() = MAX,
--               first() / last() = value at the earliest / latest ts.
--  SQLite has no built-in first/last, so they are done with window
--  functions here; see section 13 for registering real first()/last()
--  aggregate functions from Node or .NET.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. WRITE: get-or-create a series, then insert points
-- ---------------------------------------------------------------------

-- 1a. Get or create the series. :tags is a JSON object of the fields,
--     e.g. '{"site":"gent","room":"kitchen","sensor":"t1"}'.
--     tag_set is the canonical, key-sorted form (needs SQLite 3.44+ for
--     ORDER BY inside group_concat; or build the string in your app).
INSERT INTO series (metric, tag_set)
VALUES (
    :metric,
    COALESCE((SELECT group_concat(key || '=' || value, ',' ORDER BY key)
              FROM json_each(:tags)), '')
)
ON CONFLICT (metric, tag_set) DO UPDATE SET metric = excluded.metric  -- no-op, makes RETURNING fire
RETURNING series_id;

-- 1b. Store its tags (only needed the first time, harmless afterwards)
INSERT OR IGNORE INTO series_tag (series_id, key, value)
SELECT :series_id, key, value FROM json_each(:tags);

-- 1c. Insert a point. Re-sending the same (series, ts) overwrites it.
--     Cache series_id in your app (key: metric + tag_set) and run this
--     inside a transaction for batches: 50-100k rows/sec is typical.
INSERT INTO point (series_id, ts, value)
VALUES (:series_id, :ts, :value)
ON CONFLICT (series_id, ts) DO UPDATE SET value = excluded.value;


-- ---------------------------------------------------------------------
-- 2. FIND SERIES by field (tag) filter  — the building block for
--    every query below. All key/value pairs in :filter must match (AND).
--    Pass '{}' to match every series of the metric.
-- ---------------------------------------------------------------------
SELECT s.series_id, s.tag_set
FROM series s
WHERE s.metric = :metric
  AND (SELECT COUNT(*)
       FROM json_each(:filter) f
       JOIN series_tag t ON t.series_id = s.series_id
                        AND t.key = f.key AND t.value = f.value)
      = (SELECT COUNT(*) FROM json_each(:filter));

-- 2b. OR / IN on one field: room is kitchen OR living
SELECT s.series_id, s.tag_set
FROM series s
JOIN series_tag t ON t.series_id = s.series_id
WHERE s.metric = :metric
  AND t.key = 'room' AND t.value IN ('kitchen', 'living');

-- 2c. Field must NOT have a value / field must be absent
SELECT s.series_id, s.tag_set
FROM series s
WHERE s.metric = :metric
  AND NOT EXISTS (SELECT 1 FROM series_tag t
                  WHERE t.series_id = s.series_id
                    AND t.key = 'room' AND t.value = 'garage');


-- ---------------------------------------------------------------------
-- 3. RAW POINTS in a time range, with field filter
-- ---------------------------------------------------------------------
WITH sel AS (
    SELECT s.series_id, s.tag_set FROM series s
    WHERE s.metric = :metric
      AND (SELECT COUNT(*) FROM json_each(:filter) f
           JOIN series_tag t ON t.series_id = s.series_id
                            AND t.key = f.key AND t.value = f.value)
          = (SELECT COUNT(*) FROM json_each(:filter))
)
SELECT sel.tag_set,
       p.ts,
       strftime('%Y-%m-%dT%H:%M:%fZ', p.ts / 1000.0, 'unixepoch') AS time_utc,
       p.value
FROM sel
JOIN point p ON p.series_id = sel.series_id
WHERE p.ts >= :from AND p.ts < :to
ORDER BY sel.tag_set, p.ts;


-- ---------------------------------------------------------------------
-- 4. SINGLE AGGREGATE over a time range (one row per series)
--    mean / min / max / first / last / count
-- ---------------------------------------------------------------------
WITH sel AS (
    SELECT s.series_id, s.tag_set FROM series s
    WHERE s.metric = :metric
      AND (SELECT COUNT(*) FROM json_each(:filter) f
           JOIN series_tag t ON t.series_id = s.series_id
                            AND t.key = f.key AND t.value = f.value)
          = (SELECT COUNT(*) FROM json_each(:filter))
),
w AS (
    SELECT p.series_id, p.ts, p.value,
           FIRST_VALUE(p.value) OVER (PARTITION BY p.series_id ORDER BY p.ts ASC)  AS first,
           FIRST_VALUE(p.value) OVER (PARTITION BY p.series_id ORDER BY p.ts DESC) AS last
    FROM point p
    WHERE p.series_id IN (SELECT series_id FROM sel)
      AND p.ts >= :from AND p.ts < :to
)
SELECT sel.tag_set,
       COUNT(*)     AS count,
       AVG(w.value) AS mean,
       MIN(w.value) AS min,
       MAX(w.value) AS max,
       MIN(w.first) AS first,     -- same on every row of the group; MIN just picks it
       MIN(w.last)  AS last
FROM w JOIN sel USING (series_id)
GROUP BY w.series_id
ORDER BY sel.tag_set;


-- ---------------------------------------------------------------------
-- 5. TIME WINDOWS: aggregates per bucket, per series
--    (the classic "GROUP BY time(1h)" query)
-- ---------------------------------------------------------------------
WITH sel AS (
    SELECT s.series_id, s.tag_set FROM series s
    WHERE s.metric = :metric
      AND (SELECT COUNT(*) FROM json_each(:filter) f
           JOIN series_tag t ON t.series_id = s.series_id
                            AND t.key = f.key AND t.value = f.value)
          = (SELECT COUNT(*) FROM json_each(:filter))
),
b AS (
    SELECT p.series_id, p.ts, p.value,
           p.ts - p.ts % :bucket_ms AS bucket
    FROM point p
    WHERE p.series_id IN (SELECT series_id FROM sel)
      AND p.ts >= :from AND p.ts < :to
),
w AS (
    SELECT b.*,
           FIRST_VALUE(value) OVER (PARTITION BY series_id, bucket ORDER BY ts ASC)  AS first,
           FIRST_VALUE(value) OVER (PARTITION BY series_id, bucket ORDER BY ts DESC) AS last
    FROM b
)
SELECT sel.tag_set,
       w.bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', w.bucket / 1000, 'unixepoch') AS bucket_utc,
       COUNT(*)     AS count,
       AVG(w.value) AS mean,
       MIN(w.value) AS min,
       MAX(w.value) AS max,
       MIN(w.first) AS first,
       MIN(w.last)  AS last
FROM w JOIN sel USING (series_id)
GROUP BY w.series_id, w.bucket
ORDER BY sel.tag_set, w.bucket;


-- ---------------------------------------------------------------------
-- 6. TIME WINDOWS, GROUPED BY A FIELD across series
--    e.g. mean temperature per room per hour (merges all sensors in a room)
-- ---------------------------------------------------------------------
SELECT t.value                                                  AS room,
       p.ts - p.ts % :bucket_ms                                 AS bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ',
                (p.ts - p.ts % :bucket_ms) / 1000, 'unixepoch') AS bucket_utc,
       AVG(p.value) AS mean,
       MIN(p.value) AS min,
       MAX(p.value) AS max,
       COUNT(*)     AS count
FROM series s
JOIN series_tag t ON t.series_id = s.series_id AND t.key = :group_key   -- e.g. 'room'
JOIN point p      ON p.series_id = s.series_id
WHERE s.metric = :metric
  AND p.ts >= :from AND p.ts < :to
GROUP BY t.value, bucket
ORDER BY t.value, bucket;


-- ---------------------------------------------------------------------
-- 7. LAST VALUE per series ("current state" / latest reading)
--    Uses the primary key: one index seek per series, no scan.
-- ---------------------------------------------------------------------
SELECT s.tag_set,
       p.ts,
       strftime('%Y-%m-%dT%H:%M:%SZ', p.ts / 1000, 'unixepoch') AS time_utc,
       p.value
FROM series s
JOIN point p ON p.series_id = s.series_id
            AND p.ts = (SELECT MAX(ts) FROM point WHERE series_id = s.series_id)
WHERE s.metric = :metric
ORDER BY s.tag_set;


-- ---------------------------------------------------------------------
-- 8. GAP FILLING: one row per bucket even when there is no data.
--    'mean' is NULL for empty buckets; 'mean_filled' carries the
--    previous value forward (LOCF), 'mean_zero' uses 0.
-- ---------------------------------------------------------------------
WITH RECURSIVE
buckets(bucket) AS (
    SELECT :from - :from % :bucket_ms
    UNION ALL
    SELECT bucket + :bucket_ms FROM buckets WHERE bucket + :bucket_ms < :to
),
agg AS (
    SELECT ts - ts % :bucket_ms AS bucket, AVG(value) AS mean
    FROM point
    WHERE series_id = :series_id AND ts >= :from AND ts < :to
    GROUP BY bucket
),
joined AS (
    SELECT b.bucket, a.mean,
           COUNT(a.mean) OVER (ORDER BY b.bucket) AS grp   -- increments at each non-null
    FROM buckets b LEFT JOIN agg a USING (bucket)
)
SELECT bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', bucket / 1000, 'unixepoch') AS bucket_utc,
       mean,
       MAX(mean) OVER (PARTITION BY grp) AS mean_filled,
       COALESCE(mean, 0)                 AS mean_zero
FROM joined
ORDER BY bucket;


-- ---------------------------------------------------------------------
-- 9. DELTA / RATE PER WINDOW for counters (energy meter kWh, bytes sent)
--    Uses last() of each bucket minus last() of the previous bucket.
--    A drop means the counter was reset; then the new value is the delta.
-- ---------------------------------------------------------------------
WITH b AS (
    SELECT ts - ts % :bucket_ms AS bucket, ts, value
    FROM point
    WHERE series_id = :series_id AND ts >= :from AND ts < :to
),
last_per_bucket AS (
    SELECT DISTINCT bucket,
           FIRST_VALUE(value) OVER (PARTITION BY bucket ORDER BY ts DESC) AS last
    FROM b
),
d AS (
    SELECT bucket, last,
           last - LAG(last) OVER (ORDER BY bucket) AS raw_delta
    FROM last_per_bucket
)
SELECT bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', bucket / 1000, 'unixepoch') AS bucket_utc,
       last,
       CASE WHEN raw_delta < 0 THEN last ELSE raw_delta END                  AS delta,
       CASE WHEN raw_delta < 0 THEN last ELSE raw_delta END
           / (:bucket_ms / 1000.0)                                           AS rate_per_sec
FROM d
ORDER BY bucket;

-- 9b. INTEGRAL per window: area under the curve (trapezoidal rule),
--     e.g. power (W) -> energy. Result in value x seconds (W -> J);
--     divide by 3600 for Wh. The line between two points is split at
--     the bucket edges (linear interpolation), so buckets in a gap get
--     their share and the buckets add up to the whole range. The nearest
--     points outside [from, to) are included, so the range edges are
--     exact too.
WITH RECURSIVE buckets(bucket) AS (
    SELECT :from - :from % :bucket_ms
    UNION ALL
    SELECT bucket + :bucket_ms FROM buckets WHERE bucket + :bucket_ms < :to
),
pts AS (   -- the points in the range, plus the nearest one on either side
    SELECT ts, value
    FROM point
    WHERE series_id = :series_id
      AND ts >= COALESCE((SELECT MAX(ts) FROM point WHERE series_id = :series_id AND ts < :from), :from)
      AND ts <= COALESCE((SELECT MIN(ts) FROM point WHERE series_id = :series_id AND ts >= :to), :to - 1)
),
seg AS (   -- one line per pair of consecutive points
    SELECT LAG(ts) OVER (ORDER BY ts) AS t1, LAG(value) OVER (ORDER BY ts) AS v1, ts AS t2, value AS v2
    FROM pts
),
clipped AS (   -- each line cut to each bucket it crosses, and to [from, to)
    SELECT b.bucket, s.t1, s.v1, s.t2, s.v2,
           MAX(s.t1, b.bucket, :from)             AS lo,
           MIN(s.t2, b.bucket + :bucket_ms, :to)  AS hi
    FROM buckets b
    JOIN seg s ON s.t1 < b.bucket + :bucket_ms AND s.t2 > b.bucket
)
SELECT bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', bucket / 1000, 'unixepoch') AS bucket_utc,
       -- (value at lo + value at hi) / 2 * (hi - lo), the values interpolated on the line
       SUM((2 * v1 + (v2 - v1) * ((lo - t1) + (hi - t1)) / (t2 - t1)) / 2 * (hi - lo)) / 1000.0 AS integral
FROM clipped
WHERE hi > lo
GROUP BY bucket
ORDER BY bucket;


-- ---------------------------------------------------------------------
-- 10. MOVING AVERAGE over a sliding TIME window (here: last 15 minutes),
--     evaluated at every raw point. RANGE works on the ts values, so
--     irregular sampling is handled correctly.
-- ---------------------------------------------------------------------
SELECT ts,
       strftime('%Y-%m-%dT%H:%M:%SZ', ts / 1000, 'unixepoch') AS time_utc,
       value,
       AVG(value) OVER (ORDER BY ts
                        RANGE BETWEEN 900000 PRECEDING AND CURRENT ROW) AS moving_avg_15m,
       MAX(value) OVER (ORDER BY ts
                        RANGE BETWEEN 900000 PRECEDING AND CURRENT ROW) AS moving_max_15m
FROM point
WHERE series_id = :series_id AND ts >= :from AND ts < :to
ORDER BY ts;


-- ---------------------------------------------------------------------
-- 11. TOP N series by an aggregate (e.g. the 3 warmest sensors today)
-- ---------------------------------------------------------------------
SELECT s.tag_set,
       AVG(p.value) AS mean,
       MAX(p.value) AS max
FROM series s
JOIN point p ON p.series_id = s.series_id
WHERE s.metric = :metric
  AND p.ts >= :from AND p.ts < :to
GROUP BY s.series_id
ORDER BY mean DESC
LIMIT :n;


-- ---------------------------------------------------------------------
-- 12. FILTER ON THE VALUE itself: threshold breaches per window
--     (how many readings above :threshold, and when it first happened)
-- ---------------------------------------------------------------------
SELECT ts - ts % :bucket_ms AS bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', (ts - ts % :bucket_ms) / 1000, 'unixepoch') AS bucket_utc,
       COUNT(*)  AS readings_above,
       MIN(ts)   AS first_breach_ts,
       MAX(value) AS peak
FROM point
WHERE series_id = :series_id
  AND ts >= :from AND ts < :to
  AND value > :threshold
GROUP BY bucket
ORDER BY bucket;


-- ---------------------------------------------------------------------
-- 13. CALENDAR WINDOWS (days / months) in local time
--     Fixed-size buckets (ts % bucket_ms) are aligned to UTC. For
--     calendar days/months in local time, group on a formatted date.
--     'localtime' uses the OS time zone of the machine running SQLite.
-- ---------------------------------------------------------------------
SELECT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day_local,
       AVG(value) AS mean, MIN(value) AS min, MAX(value) AS max, COUNT(*) AS count
FROM point
WHERE series_id = :series_id AND ts >= :from AND ts < :to
GROUP BY day_local
ORDER BY day_local;
-- Months: strftime('%Y-%m', ...);   ISO weeks: strftime('%G-W%V', ...) (SQLite 3.46+)


-- ---------------------------------------------------------------------
-- 14. DOWNSAMPLING into the hourly rollup (run periodically, e.g. every
--     few minutes for the current + previous hour). Idempotent.
-- ---------------------------------------------------------------------
INSERT INTO point_1h (series_id, bucket, cnt, sum, min, max, first_ts, first, last_ts, last, integral)
SELECT series_id, bucket,
       COUNT(*), SUM(value), MIN(value), MAX(value),
       MIN(ts), MIN(first), MAX(ts), MIN(last),
       -- trapezoids between consecutive points within the hour (see 9b)
       TOTAL(CASE WHEN prev_ts >= bucket THEN (value + prev_value) * (ts - prev_ts) END) / 2
FROM (
    SELECT series_id, ts, value,
           ts - ts % 3600000 AS bucket,
           FIRST_VALUE(value) OVER (PARTITION BY series_id, ts - ts % 3600000 ORDER BY ts ASC)  AS first,
           FIRST_VALUE(value) OVER (PARTITION BY series_id, ts - ts % 3600000 ORDER BY ts DESC) AS last,
           LAG(ts)    OVER (PARTITION BY series_id ORDER BY ts) AS prev_ts,
           LAG(value) OVER (PARTITION BY series_id ORDER BY ts) AS prev_value
    FROM point
    WHERE series_id IN (SELECT series_id FROM series)   -- lets SQLite seek per series on the PK
      AND ts >= :from - :from % 3600000 AND ts < :to
)
GROUP BY series_id, bucket
ON CONFLICT (series_id, bucket) DO UPDATE SET
    cnt = excluded.cnt, sum = excluded.sum, min = excluded.min, max = excluded.max,
    first_ts = excluded.first_ts, first = excluded.first,
    last_ts  = excluded.last_ts,  last  = excluded.last,
    integral = excluded.integral;

-- 14b. Query the rollup: daily (or any multiple of 1 h) windows,
--      with exact mean/min/max/first/last re-aggregated from the hours.
WITH w AS (
    SELECT r.*,
           r.bucket - r.bucket % :bucket_ms AS b2,
           FIRST_VALUE(first) OVER (PARTITION BY series_id, r.bucket - r.bucket % :bucket_ms ORDER BY first_ts ASC) AS f,
           FIRST_VALUE(last)  OVER (PARTITION BY series_id, r.bucket - r.bucket % :bucket_ms ORDER BY last_ts DESC) AS l
    FROM point_1h r
    WHERE r.series_id = :series_id AND r.bucket >= :from AND r.bucket < :to
)
SELECT b2 AS bucket,
       strftime('%Y-%m-%dT%H:%M:%SZ', b2 / 1000, 'unixepoch') AS bucket_utc,
       SUM(cnt)            AS count,
       SUM(sum) / SUM(cnt) AS mean,      -- exact weighted mean, not an average of averages
       MIN(min)            AS min,
       MAX(max)            AS max,
       MIN(f)              AS first,
       MIN(l)              AS last
FROM w
GROUP BY b2
ORDER BY b2;


-- ---------------------------------------------------------------------
-- 15. RETENTION: drop raw points older than :cutoff (keep the rollups
--     longer). For big deletes, run in chunks to keep transactions short,
--     and run 'PRAGMA incremental_vacuum' / VACUUM occasionally.
-- ---------------------------------------------------------------------
DELETE FROM point
WHERE series_id IN (SELECT series_id FROM series)   -- seek per series instead of full scan
  AND ts < :cutoff;

-- Remove series that no longer have any data (tags go via ON DELETE CASCADE)
DELETE FROM series
WHERE NOT EXISTS (SELECT 1 FROM point    p WHERE p.series_id = series.series_id)
  AND NOT EXISTS (SELECT 1 FROM point_1h r WHERE r.series_id = series.series_id);


-- ---------------------------------------------------------------------
-- 16. DISCOVERY: what metrics / fields / values exist (for UI dropdowns)
-- ---------------------------------------------------------------------
SELECT metric, COUNT(*) AS series_count FROM series GROUP BY metric ORDER BY metric;

SELECT DISTINCT t.key
FROM series s JOIN series_tag t ON t.series_id = s.series_id
WHERE s.metric = :metric ORDER BY t.key;

SELECT t.value, COUNT(*) AS series_count
FROM series s JOIN series_tag t ON t.series_id = s.series_id
WHERE s.metric = :metric AND t.key = :key
GROUP BY t.value ORDER BY t.value;


-- =====================================================================
-- 17. OPTIONAL: real first() / last() aggregate functions
--     Register them on the connection, then queries 4/5 simplify to:
--
--       SELECT ts - ts % :bucket_ms AS bucket,
--              AVG(value), MIN(value), MAX(value),
--              first(value, ts), last(value, ts)
--       FROM point
--       WHERE series_id = :series_id AND ts >= :from AND ts < :to
--       GROUP BY bucket;
--
--     They take the timestamp as 2nd argument, so the result is correct
--     regardless of the order in which SQLite feeds the rows.
--
--  Node (better-sqlite3):
--
--    db.aggregate('first', {
--      start: () => ({ v: null, t: Infinity }),
--      step:  (a, v, t) => (t < a.t ? { v, t } : a),
--      result: a => a.v,
--    });
--    db.aggregate('last', {
--      start: () => ({ v: null, t: -Infinity }),
--      step:  (a, v, t) => (t > a.t ? { v, t } : a),
--      result: a => a.v,
--    });
--
--  .NET (Microsoft.Data.Sqlite), after connection.Open():
--
--    connection.CreateAggregate<double, long, (double? v, long t), double?>(
--        "first", (null, long.MaxValue),
--        (a, v, t) => t < a.t ? (v, t) : a,
--        a => a.v);
--    connection.CreateAggregate<double, long, (double? v, long t), double?>(
--        "last", (null, long.MinValue),
--        (a, v, t) => t > a.t ? (v, t) : a,
--        a => a.v);
-- =====================================================================

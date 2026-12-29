-- =====================================================================
--  SQLite time-series schema
--  Requires SQLite 3.35+ (RETURNING, window functions, UPSERT).
--
--  Model (similar to Prometheus / InfluxDB):
--    * A SERIES is one metric + one fixed set of tags (filterable fields),
--      e.g.  temperature {site=gent, room=kitchen, sensor=t1}
--    * A POINT is (series, timestamp, value).
--    * Tags live in their own indexed table, so you can filter on any
--      field without scanning the points.
--
--  Timestamps: INTEGER, Unix epoch in MILLISECONDS, always UTC.
-- =====================================================================

PRAGMA journal_mode = WAL;        -- concurrent readers while writing
PRAGMA synchronous  = NORMAL;     -- safe with WAL, much faster inserts
PRAGMA foreign_keys = ON;         -- must be set per connection

-- ---------------------------------------------------------------------
-- One row per unique (metric, tag set)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS series (
    series_id   INTEGER PRIMARY KEY,
    metric      TEXT    NOT NULL,             -- e.g. 'temperature', 'cpu.usage'
    tag_set     TEXT    NOT NULL DEFAULT '',  -- canonical: keys sorted, 'k1=v1,k2=v2'
    created_at  INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    UNIQUE (metric, tag_set)
);

-- ---------------------------------------------------------------------
-- The filterable fields (tags) of each series, one row per key/value
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS series_tag (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    key         TEXT    NOT NULL,
    value       TEXT    NOT NULL,
    PRIMARY KEY (series_id, key)
) WITHOUT ROWID;

-- Lookup "which series have host = web-1" without a scan
CREATE INDEX IF NOT EXISTS ix_series_tag_kv ON series_tag (key, value, series_id);
CREATE INDEX IF NOT EXISTS ix_series_metric ON series (metric);

-- ---------------------------------------------------------------------
-- Raw data points. WITHOUT ROWID + PK (series_id, ts) stores the rows
-- clustered by series and time: a range query is one contiguous read.
-- The PK also makes re-sending the same point idempotent (UPSERT).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS point (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    ts          INTEGER NOT NULL,   -- epoch ms, UTC
    value       REAL    NOT NULL,
    PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;

-- Only needed if you often query ALL series by time without a series filter
-- (e.g. retention deletes over a huge table). Costs write speed and disk.
-- CREATE INDEX IF NOT EXISTS ix_point_ts ON point (ts);

-- ---------------------------------------------------------------------
-- OPTIONAL: hourly rollup for long retention / fast dashboards.
-- Stores everything needed to rebuild mean/min/max/first/last/count:
--   mean = sum / count, first/last carry their own timestamps so
--   rollups can be re-rolled (hour -> day) correctly.
--   integral is the area between the hour's own points (value x ms);
--   with first/last it rebuilds the exact integral over any range.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS point_1h (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    bucket      INTEGER NOT NULL,   -- start of the hour, epoch ms UTC
    cnt         INTEGER NOT NULL,
    sum         REAL    NOT NULL,
    min         REAL    NOT NULL,
    max         REAL    NOT NULL,
    first_ts    INTEGER NOT NULL,
    first       REAL    NOT NULL,
    last_ts     INTEGER NOT NULL,
    last        REAL    NOT NULL,
    integral    REAL    NOT NULL,   -- trapezoids between this hour's points
    PRIMARY KEY (series_id, bucket)
) WITHOUT ROWID;

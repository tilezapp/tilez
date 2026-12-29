/**
 * The database schema (see docs/schema.sql). Connection-level PRAGMAs are
 * applied separately in `TimeSeriesDB`, as they must be set per connection.
 */
export const SCHEMA_VERSION = 1;

export const SCHEMA = /* sql */ `
-- One row per unique (metric, tag set)
CREATE TABLE IF NOT EXISTS series (
    series_id   INTEGER PRIMARY KEY,
    metric      TEXT    NOT NULL,
    tag_set     TEXT    NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    UNIQUE (metric, tag_set)
);

-- The filterable fields (tags) of each series, one row per key/value
CREATE TABLE IF NOT EXISTS series_tag (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    key         TEXT    NOT NULL,
    value       TEXT    NOT NULL,
    PRIMARY KEY (series_id, key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_series_tag_kv ON series_tag (key, value, series_id);
CREATE INDEX IF NOT EXISTS ix_series_metric ON series (metric);

-- Raw data points, clustered by series and time
CREATE TABLE IF NOT EXISTS point (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    ts          INTEGER NOT NULL,
    value       REAL    NOT NULL,
    PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;

-- Hourly rollup
CREATE TABLE IF NOT EXISTS point_1h (
    series_id   INTEGER NOT NULL REFERENCES series(series_id) ON DELETE CASCADE,
    bucket      INTEGER NOT NULL,
    cnt         INTEGER NOT NULL,
    sum         REAL    NOT NULL,
    min         REAL    NOT NULL,
    max         REAL    NOT NULL,
    first_ts    INTEGER NOT NULL,
    first       REAL    NOT NULL,
    last_ts     INTEGER NOT NULL,
    last        REAL    NOT NULL,
    integral    REAL    NOT NULL,
    PRIMARY KEY (series_id, bucket)
) WITHOUT ROWID;
`;

import type { Duration, TagValue, Tags, Timestamp } from './types.ts';

export const HOUR_MS = 3_600_000;

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: HOUR_MS,
  d: 86_400_000,
  w: 604_800_000,
};

/** Converts a `Timestamp` to integer epoch milliseconds. */
export function toMs(ts: Timestamp, name = 'timestamp'): number {
  const ms = ts instanceof Date ? ts.getTime() : ts;
  if (typeof ms !== 'number' || !Number.isSafeInteger(ms)) {
    throw new TypeError(`${name} must be an integer number of epoch milliseconds or a valid Date, got ${String(ts)}`);
  }
  return ms;
}

/** Converts a `Duration` (`3600000`, `'1h'`, `'15m'`, ...) to a positive integer number of milliseconds. */
export function parseDuration(d: Duration, name = 'duration'): number {
  let ms: number;
  if (typeof d === 'number') {
    ms = d;
  } else if (typeof d === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)\s*$/.exec(d);
    if (!m) throw new TypeError(`${name}: cannot parse duration '${d}' (use e.g. '500ms', '30s', '15m', '1h', '1d', '1w')`);
    ms = Number(m[1]) * UNITS[m[2]!]!;
  } else {
    throw new TypeError(`${name} must be a number of milliseconds or a string like '1h'`);
  }
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new RangeError(`${name} must be a positive whole number of milliseconds, got ${String(d)}`);
  }
  return ms;
}

export function assertFiniteNumber(v: unknown, name: string): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new TypeError(`${name} must be a finite number, got ${String(v)}`);
  }
}

export function assertNonEmptyString(v: unknown, name: string): asserts v is string {
  if (typeof v !== 'string' || v.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
}

/** Rounds `ts` down to a multiple of `step` (also correct for negative timestamps). */
export function floorTo(ts: number, step: number): number {
  return ts - (((ts % step) + step) % step);
}

export function ceilTo(ts: number, step: number): number {
  const f = floorTo(ts, step);
  return f === ts ? ts : f + step;
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export function tagValueToString(v: TagValue, name = 'tag value'): string {
  switch (typeof v) {
    case 'string':
      return v;
    case 'number':
      if (!Number.isFinite(v)) throw new TypeError(`${name} must be finite`);
      return String(v);
    case 'boolean':
      return v ? 'true' : 'false';
    default:
      throw new TypeError(`${name} must be a string, number or boolean`);
  }
}

/** Compare as SQLite does (BINARY collation = UTF-8 byte order), so tag sets match SQL-built ones. */
function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Validates tags and returns `[key, value]` pairs sorted by key. */
export function normalizeTags(tags: Tags | undefined): [string, string][] {
  if (tags === undefined || tags === null) return [];
  if (typeof tags !== 'object' || Array.isArray(tags)) throw new TypeError('tags must be an object');
  const entries: [string, string][] = [];
  for (const [k, v] of Object.entries(tags)) {
    assertNonEmptyString(k, 'tag key');
    entries.push([k, tagValueToString(v, `tag '${k}'`)]);
  }
  return entries.sort((a, b) => compareUtf8(a[0], b[0]));
}

const escapeTagPart = (s: string) => s.replace(/[\\,=]/g, '\\$&');

/**
 * Builds the canonical tag set: keys sorted, `'k1=v1,k2=v2'`. Backslash,
 * comma and equals sign are escaped with a backslash, so the string can always
 * be parsed back.
 */
export function formatTagSet(sorted: readonly (readonly [string, string])[]): string {
  return sorted.map(([k, v]) => `${escapeTagPart(k)}=${escapeTagPart(v)}`).join(',');
}

/** Parses a canonical tag set back into an object. */
export function parseTagSet(tagSet: string): Record<string, string> {
  const tags: Record<string, string> = {};
  if (tagSet === '') return tags;
  let key: string | null = null;
  let cur = '';
  for (let i = 0; i < tagSet.length; i++) {
    const c = tagSet[i]!;
    if (c === '\\' && i + 1 < tagSet.length) {
      cur += tagSet[++i];
    } else if (c === '=' && key === null) {
      key = cur;
      cur = '';
    } else if (c === ',') {
      if (key !== null) tags[key] = cur;
      key = null;
      cur = '';
    } else {
      cur += c;
    }
  }
  if (key !== null) tags[key] = cur;
  return tags;
}

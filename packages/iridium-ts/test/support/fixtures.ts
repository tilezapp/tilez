import { readFileSync } from 'node:fs';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { PointInput, Tags } from '../../src/index.ts';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Saturday 2026-03-28 00:00 UTC; the range crosses the EU DST switch (2026-03-29). */
export const T0 = Date.UTC(2026, 2, 28);
export const T_END = T0 + 3 * DAY;

export const SERIES: { metric: string; tags: Tags }[] = [
  { metric: 'temperature', tags: { site: 'gent', room: 'kitchen', sensor: 't1' } },
  { metric: 'temperature', tags: { site: 'gent', room: 'kitchen', sensor: 't2' } },
  { metric: 'temperature', tags: { site: 'gent', room: 'living', sensor: 't3' } },
  { metric: 'temperature', tags: { site: 'brugge', room: 'garage', sensor: 't4' } },
  { metric: 'humidity', tags: { site: 'gent', room: 'kitchen' } },
  { metric: 'energy', tags: { site: 'gent', meter: 'main' } },
];

/** Deterministic pseudo-random numbers in [0, 1). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * Irregularly sampled data over three days. Sensor t3 has a 5-hour gap, the
 * energy counter resets once. Returned shuffled, so nothing relies on
 * insertion order.
 */
export function generatePoints(): PointInput[] {
  const rand = rng(42);
  const points: PointInput[] = [];
  for (const [i, s] of SERIES.entries()) {
    let ts = T0 + Math.floor(rand() * 60_000);
    let counter = 1000;
    while (ts < T_END) {
      const inGap = s.tags.sensor === 't3' && ts >= T0 + 30 * HOUR && ts < T0 + 35 * HOUR;
      if (!inGap) {
        let value: number;
        if (s.metric === 'energy') {
          counter += rand() * 2;
          if (ts >= T0 + 40 * HOUR && counter > 500) counter = rand(); // meter reset
          value = counter;
        } else {
          value = Math.round((10 + i * 3 + rand() * 10) * 100) / 100;
        }
        points.push({ metric: s.metric, tags: s.tags, ts, value });
      }
      ts += 60_000 + Math.floor(rand() * 10 * 60_000);
    }
  }
  for (let i = points.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [points[i], points[j]] = [points[j]!, points[i]!];
  }
  return points;
}

/** Statements of docs/queries.sql by section label ('1a', '5', '14b', ...). */
export function loadDocQueries(): Map<string, string[]> {
  const file = fileURLToPath(new URL('../../docs/queries.sql', import.meta.url));
  const sections = new Map<string, string[]>();
  let label: string | null = null;
  let body = '';
  const flush = () => {
    if (label === null) return;
    const stmts = body
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    sections.set(label, stmts);
  };
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^-- (\d+[a-z]?)\.\s/.exec(line);
    if (m) {
      flush();
      label = m[1]!;
      body = '';
    } else if (!line.trimStart().startsWith('--')) {
      body += line.replace(/--.*$/, '') + '\n';
    }
  }
  flush();
  return sections;
}

/**
 * Only the named parameters a statement uses: node:sqlite rejects unknown ones
 * and silently binds missing ones as NULL, so a missing one is an error here.
 */
export function paramsFor(sql: string, all: Record<string, unknown>): Record<string, SQLInputValue> {
  const out: Record<string, SQLInputValue> = {};
  for (const [, name] of sql.matchAll(/:(\w+)/g)) {
    if (!(name! in all)) throw new Error(`test is missing parameter :${name}`);
    out[name!] = all[name!] as SQLInputValue;
  }
  return out;
}

/** Deep equality with a relative tolerance for floating-point numbers. */
export function expectClose(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof expected === 'number' && typeof actual === 'number') {
    const tol = 1e-9 * Math.max(1, Math.abs(expected));
    if (Math.abs(actual - expected) > tol) expect.fail(`${path}: expected ${expected}, got ${actual}`);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), `${path} should be an array`).toBe(true);
    const a = actual as unknown[];
    expect(a.length, `${path}.length`).toBe(expected.length);
    expected.forEach((e, i) => expectClose(a[i], e, `${path}[${i}]`));
    return;
  }
  if (expected !== null && typeof expected === 'object') {
    expect(actual !== null && typeof actual === 'object', `${path} should be an object`).toBe(true);
    // Compares the fields of `actual`, so expected rows may carry extra columns
    // (such as the docs' formatted *_utc strings).
    const e = expected as Record<string, unknown>;
    for (const [k, v] of Object.entries(actual as object)) expectClose(v, e[k], `${path}.${k}`);
    return;
  }
  expect(actual, path).toBe(expected);
}

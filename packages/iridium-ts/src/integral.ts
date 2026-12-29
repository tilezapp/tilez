import { MAX_FILL_BUCKETS } from './fill.ts';
import type { IntegralRow } from './types.ts';
import { floorTo } from './util.ts';

/** A point that a line starts or ends at. */
export interface Knot {
  ts: number;
  value: number;
}

/**
 * A run of consecutive points that lies within one output bucket: a raw
 * bucket, or an hour from the rollup.
 */
export interface Chunk {
  count: number;
  /** Trapezoidal integral between the chunk's own points, value × ms. */
  area: number;
  firstTs: number;
  first: number;
  lastTs: number;
  last: number;
}

export interface IntegrateOptions {
  bucket: number;
  /** Milliseconds per result unit. */
  unit: number;
  /** Lines are clipped to [from, to). */
  from: number;
  to: number;
  linear: boolean;
  /** Nearest point before `from` / at or after `to` (linear only). */
  before?: Knot | undefined;
  after?: Knot | undefined;
}

/**
 * Integrates one series per bucket from its chunks (sorted by time). The area
 * within each chunk comes from SQL; this adds the lines between chunks.
 */
export function integrate(chunks: readonly Chunk[], o: IntegrateOptions): IntegralRow[] {
  const { bucket, from, to } = o;
  const out: IntegralRow[] = [];

  // Buckets are reached in non-decreasing order, so a running append suffices.
  const add = (b: number, area: number, count: number) => {
    const last = out[out.length - 1];
    if (last && last.bucket === b) {
      last.integral += area;
      last.count += count;
    } else {
      out.push({ bucket: b, integral: area, count });
    }
  };

  const line = (a: Knot, z: Knot) => {
    if (!o.linear) {
      const b = floorTo(a.ts, bucket);
      if (b === floorTo(z.ts, bucket)) add(b, ((a.value + z.value) / 2) * (z.ts - a.ts), 0);
      return;
    }
    const lo = Math.max(a.ts, from);
    const hi = Math.min(z.ts, to);
    if (hi <= lo) return;
    const start = floorTo(lo, bucket);
    const n = Math.ceil((hi - start) / bucket);
    if (n > MAX_FILL_BUCKETS) {
      throw new RangeError(`a gap spans ${n} buckets (limit ${MAX_FILL_BUCKETS}); use a larger bucket or interpolate: 'none'`);
    }
    const slope = (z.value - a.value) / (z.ts - a.ts);
    const at = (t: number) => a.value + slope * (t - a.ts);
    for (let b = start; b < hi; b += bucket) {
      const t1 = Math.max(lo, b);
      const t2 = Math.min(hi, b + bucket);
      add(b, ((at(t1) + at(t2)) / 2) * (t2 - t1), 0);
    }
  };

  let prev = o.linear ? o.before : undefined;
  for (const c of chunks) {
    if (prev) line(prev, { ts: c.firstTs, value: c.first });
    add(floorTo(c.firstTs, bucket), c.area, c.count);
    prev = { ts: c.lastTs, value: c.last };
  }
  if (o.linear && prev && o.after) line(prev, o.after);

  for (const r of out) r.integral /= o.unit;
  return out;
}

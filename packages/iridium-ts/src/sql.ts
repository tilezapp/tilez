import type { SQLInputValue } from 'node:sqlite';
import type { SeriesSelector, TagCondition, TagValue, ValueFilter } from './types.ts';
import { assertFiniteNumber, assertNonEmptyString, tagValueToString } from './util.ts';

/**
 * Collects named parameters while a query is assembled. Each value gets a
 * unique name, so fragments can be combined in any order. (node:sqlite binds
 * a missing named parameter as NULL without complaint, so every placeholder
 * must come from here.)
 */
export class Params {
  readonly values: Record<string, SQLInputValue> = {};
  private n = 0;

  /** Registers a value and returns its placeholder, e.g. `:p3`. */
  add(value: SQLInputValue): string {
    const name = `p${this.n++}`;
    this.values[name] = value;
    return `:${name}`;
  }
}

/** Builds the WHERE condition (on table alias `s` = series) for a selector. */
export function selectorCondition(sel: SeriesSelector, p: Params, alias = 's'): string {
  const conds: string[] = [];

  if (sel.metric !== undefined) {
    assertNonEmptyString(sel.metric, 'metric');
    conds.push(`${alias}.metric = ${p.add(sel.metric)}`);
  }

  if (sel.seriesId !== undefined) {
    if (Array.isArray(sel.seriesId)) {
      const ids = sel.seriesId as readonly number[];
      ids.forEach((id) => assertSeriesId(id));
      // One JSON parameter instead of one per id: no limit on the number of ids.
      conds.push(ids.length ? `${alias}.series_id IN (SELECT value FROM json_each(${p.add(JSON.stringify(ids))}))` : '0');
    } else {
      assertSeriesId(sel.seriesId as number);
      conds.push(`${alias}.series_id = ${p.add(sel.seriesId as number)}`);
    }
  }

  if (sel.where !== undefined) {
    if (sel.where === null || typeof sel.where !== 'object' || Array.isArray(sel.where)) {
      throw new TypeError('where must be an object of tag conditions');
    }
    for (const [key, cond] of Object.entries(sel.where)) {
      assertNonEmptyString(key, 'tag key');
      conds.push(...tagConditions(key, cond, p, alias));
    }
  }

  return conds.length ? conds.join(' AND ') : '1';
}

export function isEmptySelector(sel: SeriesSelector): boolean {
  return sel.metric === undefined && sel.seriesId === undefined && (sel.where === undefined || Object.keys(sel.where).length === 0);
}

function assertSeriesId(id: number): void {
  if (!Number.isSafeInteger(id)) throw new TypeError(`seriesId must be an integer, got ${String(id)}`);
}

function tagConditions(key: string, cond: TagCondition, p: Params, alias: string): string[] {
  if (cond === null) return [tagExists(key, false, p, alias)];
  if (Array.isArray(cond)) return [tagIn(key, cond as readonly TagValue[], false, p, alias)];
  if (typeof cond !== 'object') return [tagIn(key, [cond as TagValue], false, p, alias)];

  const out: string[] = [];
  for (const [op, v] of Object.entries(cond)) {
    if (v === undefined) continue;
    switch (op) {
      case 'eq':
        out.push(tagIn(key, [v as TagValue], false, p, alias));
        break;
      case 'ne':
        out.push(tagIn(key, [v as TagValue], true, p, alias));
        break;
      case 'in':
      case 'notIn':
        if (!Array.isArray(v)) throw new TypeError(`tag '${key}': '${op}' expects an array`);
        out.push(tagIn(key, v, op === 'notIn', p, alias));
        break;
      case 'exists':
        out.push(tagExists(key, Boolean(v), p, alias));
        break;
      default:
        throw new TypeError(`tag '${key}': unknown condition '${op}' (use eq, ne, in, notIn or exists)`);
    }
  }
  return out;
}

// Positive conditions are written as `series_id IN (subquery)` so SQLite can
// drive the lookup from the (key, value) index instead of scanning all series.
function tagIn(key: string, values: readonly TagValue[], negate: boolean, p: Params, alias: string): string {
  if (values.length === 0) return negate ? '1' : '0';
  const strs = values.map((v) => tagValueToString(v, `tag '${key}'`));
  const match = strs.length === 1 ? `= ${p.add(strs[0]!)}` : `IN (${strs.map((v) => p.add(v)).join(', ')})`;
  return `${alias}.series_id ${negate ? 'NOT IN' : 'IN'} (SELECT st.series_id FROM series_tag st WHERE st.key = ${p.add(key)} AND st.value ${match})`;
}

function tagExists(key: string, exists: boolean, p: Params, alias: string): string {
  return `${alias}.series_id ${exists ? 'IN' : 'NOT IN'} (SELECT st.series_id FROM series_tag st WHERE st.key = ${p.add(key)})`;
}

/** Conditions on the value column of table alias `p`. */
export function valueConditions(f: ValueFilter | undefined, p: Params, col = 'p.value'): string[] {
  if (f === undefined) return [];
  const ops = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
  const out: string[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;
    const op = ops[k as keyof typeof ops];
    if (!op) throw new TypeError(`value filter: unknown bound '${k}' (use gt, gte, lt or lte)`);
    assertFiniteNumber(v, `value.${k}`);
    out.push(`${col} ${op} ${p.add(v)}`);
  }
  return out;
}

/** SQL for "start of the bucket containing `col`" (floor, also for negative timestamps). */
export function bucketExpr(col: string, bucketParam: string): string {
  return `(${col} - ((${col} % ${bucketParam}) + ${bucketParam}) % ${bucketParam})`;
}

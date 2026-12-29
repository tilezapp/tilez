import { describe, expect, it } from 'vitest';
import { parseHistoryQuestion } from '../../src/logging/history_query.ts';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEEP = { rawDays: 30, rollupDays: 730 };
const ask = (query: string) : ReturnType<typeof parseHistoryQuestion> => parseHistoryQuestion(new URLSearchParams(query), NOW, KEEP);

describe("a device's question to the hub's history (data-logging DL-21, DL-22)", () => {
    it('reads the latest value without a period', () => {
        expect(ask('value=abc')).toEqual({ signature: 'abc' });
        expect(ask('value=abc&grouping=5m')).toEqual({ signature: 'abc' });
    });

    it('reads every value of a period, grouped to fit where there are too many, and only hourly where every value is no longer kept', () => {
        expect(ask('value=abc&period=24h')).toEqual({ signature: 'abc', read: { from: NOW - DAY, to: NOW, atMost: 5000, otherwise: '1m', source: 'raw' } });
        expect(ask('value=abc&period=7d')).toEqual({ signature: 'abc', read: { from: NOW - 7 * DAY, to: NOW, atMost: 5000, otherwise: '5m', source: 'raw' } });
        // Every value is kept for 30 days: before that, the hourly averages.
        expect(ask('value=abc&period=90d')).toEqual({ signature: 'abc', read: { from: NOW - 90 * DAY, to: NOW, grouping: '1h', source: 'rollup' } });
    });

    it('groups by an interval with a function, or gives one value over the period', () => {
        expect(ask('value=abc&period=24h&grouping=15m&func=max')).toEqual({ signature: 'abc', read: { from: NOW - DAY, to: NOW, grouping: '15m', func: 'max', source: 'raw' } });
        expect(ask('value=abc&period=7d&func=mean')).toEqual({ signature: 'abc', read: { from: NOW - 7 * DAY, to: NOW, func: 'mean', source: 'raw' } });
    });

    it('refuses what it cannot answer', () => {
        expect(ask('period=24h')).toBe('Say which value ("value", its signature).');
        expect(ask('value=abc&period=soon')).toBe('The period is a duration such as 15m, 24h or 7d.');
        expect(ask('value=abc&period=30d&grouping=10s')).toMatch(/a minute at least/);
        expect(ask('value=abc&period=365d&grouping=1m')).toMatch(/at most 5000 values/);
        expect(ask('value=abc&func=median')).toMatch(/"func" is one of/);
    });
});

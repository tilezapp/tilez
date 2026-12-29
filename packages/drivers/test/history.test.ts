import { describe, expect, it } from 'vitest';
import { historyAsked, historyOptionsOf } from '../src/history.ts';
import { buildQuery } from '../src/influx_query.ts';

// A value's history from its own connection, for a trend (tiles.md SP-14).

const POWER = { measurement: 'power', field: 'value', where: [{ tag: 'room', value: 'kitchen' }] };

describe('a history asked of the value\'s own connection', () => {
    it('is the last 24 hours, grouped to fit, unless the settings say otherwise', () => {
        expect(historyAsked({})).toEqual({ period: '24h', grouping: '5m' });
        expect(historyAsked({ period: '7d' })).toEqual({ period: '7d', grouping: '30m' });
        expect(historyAsked({ period: ' ', grouping: '1h', func: 'max' })).toEqual({ period: '24h', grouping: '1h', func: 'max' });
    });

    it('asks InfluxDB for the same field with the same filters', () => {
        const options = historyOptionsOf('influx', POWER, {});

        expect(options).toEqual({ ...POWER, period: '24h', grouping: '5m' });
        expect(buildQuery({ id: 't/.history', ...options }, new Date())).toBe('select mean("value") from "power" where "room"::tag = \'kitchen\' and time > now() - 24h group by time(5m) fill(previous)');
    });

    it('takes the period of an InfluxDB value over one, and leaves a list or a query as it is', () => {
        expect(historyOptionsOf('influx', { ...POWER, func: 'max', period: '7d' }, {})).toMatchObject({ func: 'max', period: '7d', grouping: '30m' });
        expect(historyOptionsOf('influx', { ...POWER, func: 'max', period: '7d' }, { period: '1h', func: 'mean' })).toMatchObject({ func: 'mean', period: '1h', grouping: '1m' });
        expect(historyOptionsOf('influx', { ...POWER, period: '7d', grouping: '1h' }, {})).toBeUndefined();
        expect(historyOptionsOf('influx', { query: 'select 1' }, {})).toBeUndefined();
    });

    it('asks a hub\'s history and the demo', () => {
        expect(historyOptionsOf('tilez-hub', { value: 'abc' }, { period: '1h' })).toEqual({ value: 'abc', period: '1h', grouping: '1m' });
        expect(historyOptionsOf('tilez-hub', { value: 'abc', period: '1h' }, {})).toBeUndefined();
        expect(historyOptionsOf('demo', { device: 'energy', value: 'pv' }, {})).toEqual({ device: 'energy', value: 'pv', history: '24h' });
        expect(historyOptionsOf('demo', { device: 'energy', value: 'pv' }, { period: '6h' })).toMatchObject({ history: '24h' });
        expect(historyOptionsOf('demo', { device: 'energy', value: 'pv' }, { period: '30d' })).toMatchObject({ history: '7d' });
        expect(historyOptionsOf('demo', { device: 'energy' }, {})).toBeUndefined();
    });

    it('asks nothing of a connection that keeps none', () => {
        expect(historyOptionsOf('hubitat', { device: '7', attribute: 'temperature' }, {})).toBeUndefined();
    });
});

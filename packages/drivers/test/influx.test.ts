import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InfluxDriver, readingsOf } from '../src/influx.ts';
import { buildQuery } from '../src/influx_query.ts';
import { fakeHost, source } from './support/fake_host.ts';

/** An answer as InfluxDB 1.8 and 2.7 give it: a series with these columns and rows. */
const answerOf = (columns: string[], values: unknown[][]) : unknown => ({ results: [{ statement_id: 0, series: [{ name: 'washer', columns, values }] }] });

describe('Influx driver', () => {
    beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 9, 14, 12, 0, 0) }));
    afterEach(() => vi.useRealTimers());

    it('builds queries from field and measurement, or from a template', () => {
        const now = new Date(2026, 9, 14, 12, 0, 0);
        expect(buildQuery(source('a', { measurement: 'solar', field: 'pv_power', func: 'mean', period: '10s' }), now)).toBe(
            'select mean("pv_power") from "solar" where time > now() - 10s',
        );
        expect(buildQuery(source('c', { measurement: 'solar', field: 'pv_power' }), now)).toBe('select last("pv_power") from "solar"');
        expect(buildQuery(source('d', { measurement: 'solar', field: 'pv_power', period: '7d', grouping: '1d', tz: 'Europe/Brussels' }), now)).toBe(
            `select mean("pv_power") from "solar" where time > now() - 7d group by time(1d) fill(previous) tz('Europe/Brussels')`,
        );
        expect(buildQuery(source('f', { measurement: 'solar', field: 'pv_power', tz: "O'Hare" }), now)).toBe(
            `select last("pv_power") from "solar" tz('O\\'Hare')`,
        );
        expect(buildQuery(source('e', { measurement: 'solar', field: 'pv_power', func: 'max', grouping: '1h' }), now)).toBe(
            'select max("pv_power") from "solar" group by time(1h) fill(previous)',
        );
        expect(buildQuery(source('b', { query: "select x from y where time>'{{now`yyyy-MM-dd}}'" }), now)).toBe(
            "select x from y where time>'2026-10-14'",
        );
    });

    it('filters on tags: all of them must hold, before the period', () => {
        const now = new Date(2026, 9, 14, 12, 0, 0);
        const filtered = (where: unknown, more = {}) : string | undefined => buildQuery(source('a', { measurement: 'tilez', field: 'value', where, ...more }), now);

        expect(filtered([{ tag: 'device', value: '7' }])).toBe(`select last("value") from "tilez" where "device"::tag = '7'`);
        expect(filtered([{ tag: 'device', op: '=', value: '7' }, { tag: 'attribute', op: '!=', value: 'level' }], { period: '24h', grouping: '1h' })).toBe(
            `select mean("value") from "tilez" where "device"::tag = '7' and "attribute"::tag != 'level' and time > now() - 24h group by time(1h) fill(previous)`,
        );
        expect(filtered([{ tag: 'room', op: '=~', value: 'kitchen|bedroom' }, { tag: 'path', op: '!~', value: '^home/(attic|cellar)\\/' }])).toBe(
            `select last("value") from "tilez" where "room"::tag =~ /kitchen|bedroom/ and "path"::tag !~ /^home\\/(attic|cellar)\\//`,
        );
        expect(filtered([])).toBe('select last("value") from "tilez"');
    });

    it('keeps a quote or a backslash inside the text it is in', () => {
        const where = [{ tag: 'a"b', value: "Tom's \\ room" }];
        expect(buildQuery(source('a', { measurement: 'm', field: 'f', where }), new Date())).toBe(`select last("f") from "m" where "a\\"b"::tag = 'Tom\\'s \\\\ room'`);
    });

    it('fails a source whose filter is not finished, rather than showing what it was to leave out', async () => {
        const fake = fakeHost('influx', { url: 'http://influx.test/' }, {});
        const driver = new InfluxDriver();
        await driver.init({ url: 'http://influx.test/' }, fake.host);
        const sources = [source('noValue', { measurement: 'm', field: 'f', where: [{ tag: 'room' }] }), source('unknown', { measurement: 'm', field: 'f', where: [{ tag: 'room', op: '>', value: 'x' }] })];
        sources.forEach((each) => driver.register(each));

        await driver.refresh(sources);
        expect(fake.failed).toEqual(['noValue: a filter needs a tag and a value', "unknown: a filter's condition is one of =, !=, =~, !~"]);
        expect(fake.calls).toEqual([]);
    });

    it('reads an answer as a time series, without the rows that have no value', () => {
        expect(readingsOf(answerOf(['time', 'mean'], [[1000, 79.5], [2000, null], [3000, 80]]))).toEqual([{ time: 1000, value: 79.5 }, { time: 3000, value: 80 }]);
    });

    it('reads texts and yes or no as they are, for a text or a status tile', () => {
        const texts = ['washing', 'rinsing, hot', 'spinning "fast"', 'line one\nline two', '7'];
        expect(readingsOf(answerOf(['time', 'last'], texts.map((text, index) => [index, text]))).map((reading) => reading.value)).toEqual(texts);
        expect(readingsOf(answerOf(['time', 'last'], [[1000, false], [2000, true]])).map((reading) => reading.value)).toEqual([false, true]);
    });

    it('reads the first value of each row, of every series', () => {
        const series = [{ name: 'washer', columns: ['time', 'mode', 'power'], values: [[1000, 'idle', 5]] }, { name: 'dryer', columns: ['time', 'mode', 'power'], values: [[2000, 'drying', 900]] }];
        expect(readingsOf({ results: [{ statement_id: 0, series }] })).toEqual([{ time: 1000, value: 'idle' }, { time: 2000, value: 'drying' }]);
    });

    it('reads nothing where there is nothing, and no list as a reading', () => {
        expect(readingsOf({ results: [{ statement_id: 0 }] })).toEqual([]);
        expect(readingsOf(answerOf(['fieldKey', 'fieldType'], [['mode', 'string']]))).toEqual([]);
        expect(readingsOf(null)).toEqual([]);
    });

    it('says why a query could not be done, where InfluxDB answers with an error', async () => {
        const error = 'unsupported mean iterator type: *query.stringInterruptIterator';
        const fake = fakeHost('influx', { url: 'http://influx.test/' }, { 'http://influx.test/query': { body: JSON.stringify({ results: [{ statement_id: 0, error }] }) } });
        const driver = new InfluxDriver();
        await driver.init({ url: 'http://influx.test/' }, fake.host);
        const mode = source('mode', { measurement: 'washer', field: 'mode', func: 'mean' });
        driver.register(mode);

        await driver.refresh([mode]);
        expect(fake.failed).toEqual([`mode: ${error}`]);
        expect(await driver.read(mode)).toBeNull();
    });

    it('queries the due sources one after the other, and fails a source on its own', async () => {
        const fake = fakeHost('influx', { url: 'http://influx.test/' }, { 'http://influx.test/query': { body: JSON.stringify(answerOf(['time', 'last'], [[0, 79.5]])) } });
        const driver = new InfluxDriver();
        await driver.init({ url: 'http://influx.test/', org: 'My home', database: 'home', token: 't' }, fake.host);
        const fast = source('fast', { query: 'select last(tempf) from weather' });
        const slow = source('slow', { query: 'select 1' });
        const empty = source('empty');
        driver.register(fast);
        driver.register(slow);
        driver.register(empty);

        await driver.refresh([fast, slow, empty]);
        expect(fake.calls.map((call) => call.url)).toEqual([
            `http://influx.test/query?org=My%20home&db=home&epoch=ms&q=${encodeURIComponent('select last(tempf) from weather')}`,
            'http://influx.test/query?org=My%20home&db=home&epoch=ms&q=select%201',
        ]);
        expect(fake.calls[0]?.init?.headers).toEqual({ Authorization: 'Token t', Accept: 'application/json' });
        expect(await driver.read(fast)).toEqual([{ time: 0, value: 79.5 }]);

        expect(fake.failed).toEqual(['empty: the source has neither a query nor a measurement with a field']);

        await driver.refresh([fast]);
        expect(fake.calls).toHaveLength(3);
        expect(fake.notified).toEqual(['fast', 'slow', 'fast']);
    });
});

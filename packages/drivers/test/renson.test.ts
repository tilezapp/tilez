import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RensonDriver } from '../src/renson.ts';
import { fakeHost, source } from './support/fake_host.ts';

// Made up in the format the legacy driver read (`legacy/renson.ts`): rooms by number, each with
// its valves (`actuator`) and sensors, a list or a single item.
const CURRENT = {
    room: {
        '1': {
            name: 'Badkamer',
            actuator: [{ parameter: { flow_rate: { value: 42.5, unit: 'm3/h' } } }, { parameter: { flow_rate: { value: 9 } } }],
            sensor: [
                { type: 'indoor temperature', parameter: { temperature: { value: 21.4 } } },
                { type: 'indoor relative humidity', parameter: { humidity: { value: 63 } } },
                { type: 'indoor volatile organic compounds', parameter: { concentration: { value: 1.2 } } },
                { type: 'indoor CO2', parameter: { concentration: { value: 812 } } },
                { type: 'something new', parameter: { level: { value: 3 } } },
            ],
        },
        '2': {
            name: ' ',
            actuator: { parameter: { flow_rate: { value: 15 } } },
            sensor: { type: 'indoor temperature', parameter: { temperature: { value: 'n/a' } } },
        },
    },
};

// As a real Healthbox answered a room's boost (2026-11-02).
const BOOST_OFF = { default_level: 100.0, default_timeout: 900, enable: false, level: 100.0, remaining: 0, timeout: 900 };

const answers = (current: unknown = CURRENT) => ({
    'http://10.0.0.5/v2/api/data/current': { body: JSON.stringify(current) },
    'http://10.0.0.5/v2/api/api_key': { body: '' },
    'http://10.0.0.5/v1/api/boost/': { body: JSON.stringify(BOOST_OFF) },
});

describe('Renson driver', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('reports a reading per room, with the first valve\'s flow and the known sensors', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, answers());
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);
        const bathroom = source('b', { tag: 'device', tagValue: '1' });
        const flow = source('f', { tag: 'device', tagValue: '2', attribute: 'flow_rate' });
        driver.register(bathroom);
        driver.register(flow);

        await driver.refresh([bathroom]);
        expect(fake.calls.map((call) => call.url)).toEqual(['http://10.0.0.5/v2/api/data/current', 'http://10.0.0.5/v1/api/boost/1', 'http://10.0.0.5/v1/api/boost/2']);
        expect(fake.notified).toEqual(['b', 'f']);
        expect((await driver.read(bathroom))?.[0]?.value).toEqual({ flow_rate: 42.5, temperature: 21.4, humidity: 63, voc: 1.2, co2: 812, boost: false, boostRemaining: 0 });
        // A single valve and sensor rather than a list; a value that is no number is left out.
        expect(await driver.read(flow)).toEqual([{ tags: { device: '2' }, value: 15 }]);
    });

    it('lists the rooms by name, then their readings with units', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, answers());
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);

        expect(await driver.choices('tagValue', {})).toEqual([
            { value: '1', label: 'Badkamer', offers: ['record', 'number'] },
            { value: '2', label: '2', offers: ['record', 'number'] },
        ]);
        // The room's boost is read for its choices, though no source names it yet.
        expect((await driver.choices('attribute', { tagValue: '1' })).map((choice) => choice.detail)).toEqual(['42.5 m³/h', '21.4 °C', '63 %', '1.2 ppm', '812 ppm', 'off', '0 s']);
        expect(await driver.describeSource({ tag: 'device', tagValue: '1', attribute: 'co2' })).toEqual({
            gives: { kind: 'number', unit: 'ppm' },
            commands: [{ name: 'boost', label: 'Boost the room' }, { name: 'end_boost', label: 'End the boost' }],
        });
    });

    it('sends the API key first and then once an hour, as a JSON string', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5', port: 8080 }, {
            'http://10.0.0.5:8080/v2/api/data/current': { body: JSON.stringify(CURRENT) },
            'http://10.0.0.5:8080/v2/api/api_key': { body: '' },
        });
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5', port: 8080, key: 'abc"1' }, fake.host);
        const room = source('r');
        driver.register(room);

        await driver.refresh([room]);
        await driver.refresh([room]);
        vi.advanceTimersByTime(60 * 60 * 1000 + 1);
        await driver.refresh([room]);

        const keys = fake.calls.filter((call) => call.url.endsWith('/v2/api/api_key'));
        expect(fake.calls).toHaveLength(5);
        expect(keys).toHaveLength(2);
        expect(keys[0]?.init).toMatchObject({ method: 'POST', body: '"abc\\"1"' });
    });

    it('boosts the source\'s room and ends it, reading the boost back at once', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, answers());
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);
        const room = source('r', { tag: 'device', tagValue: '1' });

        expect(await driver.command('boost', undefined, room)).toBe(true);
        expect(await driver.command('end_boost', undefined, room)).toBe(true);
        expect(fake.calls.map((call) => [call.url, call.init.method, call.init.body])).toEqual([
            ['http://10.0.0.5/v1/api/boost/1', 'PUT', '{"enable":true}'],
            ['http://10.0.0.5/v1/api/boost/1', undefined, undefined],
            ['http://10.0.0.5/v1/api/boost/1', 'PUT', '{"enable":false}'],
            ['http://10.0.0.5/v1/api/boost/1', undefined, undefined],
        ]);
        expect(await driver.command('set_setpoint', 20, room)).toBe(false);
        // On and off only for the boost itself, on a switch tile.
        expect(await driver.command('on', undefined, room)).toBe(false);
        await expect(driver.command('boost', undefined, source('all'))).rejects.toThrow('a boost needs a room');
    });

    it('reads the boost of the rooms in use every 30 s, and a switch on it boosts', async () => {
        let boost = BOOST_OFF;
        const fake = fakeHost('renson', { host: '10.0.0.5' }, (url, init) => {
            if (url.includes('/v1/api/boost/') && init.method === 'PUT') {
                boost = { ...BOOST_OFF, enable: JSON.parse(String(init.body)).enable, remaining: 900 };
            }

            return { body: JSON.stringify(url.includes('/v1/api/boost/') ? boost : CURRENT) };
        });
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);
        const toggle = source('t', { tag: 'device', tagValue: '2', attribute: 'boost' });
        driver.register(toggle);
        const boostReads = () : number => fake.calls.filter((call) => call.url.endsWith('/boost/2') && call.init.method === undefined).length;

        await driver.refresh([toggle]);
        await driver.refresh([toggle]);
        expect(boostReads()).toBe(1);
        vi.advanceTimersByTime(30_000);
        await driver.refresh([toggle]);
        expect(boostReads()).toBe(2);

        // One command, whose values are a status tile's states; true and false match "true" and "false" (status-tile ST-2).
        expect(await driver.describeSource({ tag: 'device', tagValue: '2', attribute: 'boost' })).toEqual({
            gives: { kind: 'onOff' },
            commands: [{ name: 'set_boost', label: 'Boost on or off', argument: { kind: 'text', values: [{ value: 'true', label: 'Boost' }, { value: 'false', label: 'No boost' }] } }],
        });
        // A switch tile sends on and off without choosing them.
        expect(await driver.command('on', undefined, toggle)).toBe(true);
        expect(await driver.read(toggle)).toEqual([{ tags: { device: '2' }, value: true }]);
        expect(await driver.read(source('left', { tag: 'device', tagValue: '2', attribute: 'boostRemaining' }))).toEqual([{ tags: { device: '2' }, value: 900 }]);
        expect(await driver.command('set_boost', 'false', toggle)).toBe(true);
        expect(await driver.read(toggle)).toEqual([{ tags: { device: '2' }, value: false }]);
        expect(await driver.command('set_boost', 'maybe', toggle)).toBe(false);
    });

    it('reports the room without a boost that cannot be read, failing nothing', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, { ...answers(), 'http://10.0.0.5/v1/api/boost/': { status: 404, body: '' } });
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);
        const room = source('r', { tag: 'device', tagValue: '2' });
        driver.register(room);

        await driver.refresh([room]);
        expect(fake.failed).toEqual([]);
        expect(await driver.read(room)).toEqual([{ tags: { device: '2' }, value: { flow_rate: 15 } }]);
    });

    it('fails the due sources with the reason, and the test says it', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, { 'http://10.0.0.5/': { status: 503, body: '' } });
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);
        const room = source('r');
        driver.register(room);

        await driver.refresh([room]);
        expect(fake.failed).toEqual(['r: /v2/api/data/current answered 503']);
        expect(await driver.test()).toEqual({ ok: false, reason: '/v2/api/data/current answered 503' });
    });

    it('passes the test with the rooms it read', async () => {
        const fake = fakeHost('renson', { host: '10.0.0.5' }, answers());
        const driver = new RensonDriver();
        await driver.init({ host: '10.0.0.5' }, fake.host);

        expect(await driver.test()).toEqual({ ok: true, detail: 'Read 2 readings.' });
    });
});

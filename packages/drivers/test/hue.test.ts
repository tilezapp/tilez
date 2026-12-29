import { describe, expect, it } from 'vitest';
import type { DataSource, Host, HostFetchInit, HostStream } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { buttonEventText, commandBody, EventStreamParser, hexToXy, HueDriver, luxOf, xyToHex } from '../src/hue.ts';
import { HUE_ROOT_CERTIFICATES } from '../src/hue_ca.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import bridgeFixture from './fixtures/hue/v2_resources.json' with { type: 'json' };

// The Hue driver on v2 (docs/specs/hue-driver.md §8), against the test bridge's v2 resources as they
// were on 2026-11-03 (BSB002, 1.78.0): one light, off, in its room, with one scene. It has no sensors
// or zones: a motion sensor, a dimmer switch and a zone are made up in the format of Signify's v2
// documentation.

declare const TextEncoder: new () => { encode(text: string) : Uint8Array };
declare const setTimeout: (callback: () => void, ms: number) => unknown;

const BASE = 'https://10.0.0.40';
const BRIDGE_ID = '001788fffe4a2c10';
const CONFIG = { host: '10.0.0.40', key: 'test-key', bridgeId: BRIDGE_ID };
const LIGHT = '24b6afd8-3bfb-4f20-a783-924bf836d6f4';
const ROOM = '58cc6375-e24c-4537-a2d2-52f51f647391';
const ROOM_GROUPED = 'aea789cf-8e3f-45fa-acea-b51419a4b2a0';
const SCENE = 'fccea4b3-ed36-46cd-a6bf-c920489e7f62';
const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...options });
const owner = (rid: string) => ({ rid, rtype: 'device' });
const CHANGED = '2026-11-03T10:00:00.000Z';

const MADE_UP: Record<string, unknown>[] = [
    {
        id: 'dev-hall',
        product_data: { model_id: 'SML001', product_name: 'Hue motion sensor' },
        metadata: { name: 'Hall sensor', archetype: 'unknown_archetype' },
        services: [{ rid: 'motion-hall', rtype: 'motion' }, { rid: 'temp-hall', rtype: 'temperature' }, { rid: 'lux-hall', rtype: 'light_level' }, { rid: 'power-hall', rtype: 'device_power' }],
        type: 'device',
    },
    { id: 'motion-hall', id_v1: '/sensors/5', owner: owner('dev-hall'), enabled: true, motion: { motion: true, motion_valid: true, motion_report: { changed: CHANGED, motion: true } }, type: 'motion' },
    { id: 'temp-hall', id_v1: '/sensors/6', owner: owner('dev-hall'), enabled: true, temperature: { temperature: 21.34, temperature_valid: true, temperature_report: { changed: CHANGED, temperature: 21.34 } }, type: 'temperature' },
    { id: 'lux-hall', id_v1: '/sensors/7', owner: owner('dev-hall'), enabled: true, light: { light_level: 20001, light_level_valid: true, light_level_report: { changed: CHANGED, light_level: 20001 } }, type: 'light_level' },
    { id: 'power-hall', id_v1: '/sensors/5', owner: owner('dev-hall'), power_state: { battery_state: 'normal', battery_level: 87 }, type: 'device_power' },
    {
        id: 'dev-dimmer',
        product_data: { model_id: 'RWL022', product_name: 'Hue dimmer switch' },
        metadata: { name: 'Dimmer', archetype: 'unknown_archetype' },
        services: [{ rid: 'button-1', rtype: 'button' }, { rid: 'button-4', rtype: 'button' }, { rid: 'power-dimmer', rtype: 'device_power' }],
        type: 'device',
    },
    { id: 'button-1', id_v1: '/sensors/8', owner: owner('dev-dimmer'), metadata: { control_id: 1 }, button: { last_event: 'short_release', button_report: { updated: '2026-11-03T09:00:00.000Z', event: 'short_release' } }, type: 'button' },
    { id: 'button-4', id_v1: '/sensors/8', owner: owner('dev-dimmer'), metadata: { control_id: 4 }, button: { last_event: 'long_press', button_report: { updated: CHANGED, event: 'long_press' } }, type: 'button' },
    { id: 'power-dimmer', id_v1: '/sensors/8', owner: owner('dev-dimmer'), power_state: { battery_state: 'normal', battery_level: 100 }, type: 'device_power' },
    { id: 'zone-reading', id_v1: '/groups/82', metadata: { name: 'Reading corner', archetype: 'reading' }, children: [{ rid: LIGHT, rtype: 'light' }], services: [{ rid: 'grouped-zone', rtype: 'grouped_light' }], type: 'zone' },
    { id: 'grouped-zone', id_v1: '/groups/82', owner: { rid: 'zone-reading', rtype: 'zone' }, on: { on: false }, dimming: { brightness: 0 }, type: 'grouped_light' },
];
const RESOURCES = [...(bridgeFixture.data as Record<string, unknown>[]), ...MADE_UP];

interface Call {
    method: string;
    url: string;
    init: HostFetchInit;
    body: unknown;
}

const json = (body: unknown, status = 200) : RecordedResponse => ({ status, body: JSON.stringify(body) });

/** A stream the test feeds: `send` a message of events, `end` it. */
function fakeStream(status = 200) {
    const data = new Set<(data: Uint8Array) => void>();
    const closes = new Set<(reason?: string) => void>();
    let closed = false;
    const end = (reason?: string) : void => {
        if (!closed) {
            closed = true;
            closes.forEach((listener) => listener(reason));
        }
    };
    const stream: HostStream = {
        status,
        headers: { 'content-type': 'text/event-stream' },
        onData: (listener) => {
            data.add(listener);
            return () => data.delete(listener);
        },
        onClose: (listener) => {
            closes.add(listener);
            return () => closes.delete(listener);
        },
        close: async () => end(),
    };

    return {
        stream,
        send: (events: unknown, id = '1:0') => data.forEach((listener) => listener(new TextEncoder().encode(`id: ${id}\ndata: ${JSON.stringify(events)}\n\n`))),
        end,
        isClosed: () => closed,
    };
}

/**
 * The test host with the bridge's answers; `answer` may answer a call differently. `streams` are
 * given out in turn to `host.stream`; `sleep` really waits a little, so that the stream's loop yields.
 */
async function started(config: Record<string, unknown> = CONFIG, options: { answer?: (call: Call) => RecordedResponse | undefined; streams?: HostStream[]; resources?: Record<string, unknown>[] } = {}) {
    const calls: Call[] = [];
    const resources = options.resources ?? RESOURCES;
    const opened: { url: string; init: HostFetchInit }[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.hue,
        config,
        http: (url: string, init: HostFetchInit) => {
            const call = { method: init.method ?? 'GET', url, init, body: init.body ? JSON.parse(String(init.body)) : undefined };
            calls.push(call);
            const special = options.answer?.(call);
            if (special) {
                return special;
            }
            const path = url.slice(BASE.length);
            const type = /^\/clip\/v2\/resource\/([a-z_]+)$/.exec(path)?.[1];
            if (call.method === 'GET' && type) {
                return json({ errors: [], data: resources.filter((resource) => resource.type === type) });
            }
            if (call.method === 'GET' && path === '/api/config') {
                return json({ name: 'Hue Bridge', bridgeid: BRIDGE_ID.toUpperCase(), apiversion: '1.78.0' });
            }
            if (call.method === 'PUT') {
                return json({ errors: [], data: [{ rid: path.split('/').at(-1), rtype: path.split('/').at(-2) }] });
            }

            return { status: 404, body: '' };
        },
        stream: (url, init) => {
            opened.push({ url, init });
            const next = options.streams?.shift();
            if (!next) {
                throw new Error('no stream');
            }
            return next;
        },
    });
    const sleeps: number[] = [];
    const host: Host = {
        ...test.host,
        sleep: (ms) => {
            sleeps.push(ms);
            return new Promise((resolve) => setTimeout(resolve, 2));
        },
    };
    const driver = new HueDriver();
    await driver.init(config, host);

    return { driver, test, calls, opened, sleeps };
}

const settle = async (rounds = 10) : Promise<void> => {
    for (let i = 0; i < rounds; i++) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 3));
    }
};

const paths = (calls: readonly Call[]) : string[] => calls.map((call) => `${call.method} ${call.url.slice(BASE.length)}`);

describe('hue: values', () => {
    it('turns CIE xy into a color and back, close enough to give the same color', () => {
        expect(xyToHex(0.7006, 0.2993)).toBe('#ff0000');
        expect(hexToXy('#ff0000')).toEqual([0.7006, 0.2993]);
        const [x, y] = hexToXy('#3366cc')!;
        expect(xyToHex(x, y)).toMatch(/^#[0-9a-f]{6}$/);
        expect(hexToXy('red')).toBeUndefined();
        expect(xyToHex(0.3, 0)).toBe('#ffffff');
    });

    it('reads a light level in lux, and a button event in words', () => {
        expect(luxOf(20001)).toBe(100);
        expect(luxOf(1)).toBe(1);
        expect(buttonEventText(4, 'short_release')).toBe('4 short release');
        expect(buttonEventText(undefined, 'long_press')).toBe('long press');
    });

    it('builds the body of each command in v2\'s form, refusing what it cannot send', () => {
        expect(commandBody('on', undefined)).toEqual({ on: { on: true } });
        expect(commandBody('setLevel', 30)).toEqual({ on: { on: true }, dimming: { brightness: 30 } });
        expect(commandBody('setLevel', 0)).toEqual({ on: { on: false } });
        expect(commandBody('setLevel', '100')).toEqual({ on: { on: true }, dimming: { brightness: 100 } });
        expect(commandBody('setColorTemperature', 4000)).toEqual({ on: { on: true }, color_temperature: { mirek: 250 } });
        expect(commandBody('setColorTemperature', 1000, { min: 153, max: 447 })).toEqual({ on: { on: true }, color_temperature: { mirek: 447 } });
        expect(commandBody('setColor', '#ff0000')).toEqual({ on: { on: true }, color: { xy: { x: 0.7006, y: 0.2993 } } });
        expect(commandBody('blink', undefined)).toBeUndefined();
        expect(() => commandBody('setLevel', 'much')).toThrow('Brightness takes a number');
        expect(() => commandBody('setColor', 'red')).toThrow('Color takes #rrggbb');
    });

    it('reads server-sent events from pieces cut anywhere, CRLF and comments included', () => {
        const parser = new EventStreamParser();

        expect(parser.push(': hi\n\nid: 1:0\nda')).toEqual([]);
        expect(parser.push('ta: [{"type":"update"}]\r\n\r\nid: 2:0\ndata: [1,')).toEqual([[{ type: 'update' }]]);
        expect(parser.push('2]\n\ndata: not json\n\n')).toEqual([[1, 2]]);
    });
});

describe('hue: reading (HU-16, HU-17, HU-19)', () => {
    it('reads by v2 id or by a v1 number, one request per type, over HTTPS with the bridge\'s trust and key', async () => {
        const { driver, test, calls } = await started();
        const sources = [
            source('light', { kind: 'light', item: LIGHT }),
            source('v1', { kind: 'light', item: '1' }),
            source('bri', { kind: 'light', item: '1', value: 'brightness' }),
            source('ct', { kind: 'light', item: '1', value: 'colorTemperature' }),
            source('reachable', { kind: 'light', item: '1', value: 'reachable' }),
            source('room', { kind: 'room', item: '81' }),
            source('allOn', { kind: 'room', item: ROOM, value: 'allOn' }),
            source('motion', { kind: 'sensor', item: '5' }),
            source('temp', { kind: 'sensor', item: '6', value: 'temperature' }),
            source('lux', { kind: 'sensor', item: 'dev-hall', value: 'lightLevel' }),
            source('button', { kind: 'sensor', item: '8', value: 'buttonEvent' }),
            source('battery', { kind: 'sensor', item: '5', value: 'battery' }),
        ];
        await driver.refresh(sources);

        expect(paths(calls)).toEqual(['light', 'device', 'zigbee_connectivity', 'room', 'grouped_light', 'motion', 'temperature', 'light_level', 'button', 'device_power'].map((type) => `GET /clip/v2/resource/${type}`));
        expect(calls[0]?.init.headers).toEqual({ 'hue-application-key': 'test-key' });
        expect(calls[0]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], serverName: BRIDGE_ID });
        const values = await Promise.all(sources.map(async (each) => (await driver.read(each))?.[0]?.value));
        // The light is off, at 100 %, in color temperature (280 mirek); its room is off.
        const light = { switch: 'off', level: 100, colorTemperature: 3571, color: xyToHex(0.4019, 0.3903), colorMode: 'CT' };
        expect(values).toEqual([light, light, 0, 3571, true, { switch: 'off' }, false, true, 21.34, 100, '4 long press', 87]);
        expect(test.notified).toHaveLength(12);
        expect(test.failures).toEqual([]);
    });

    it('fails a source whose item is gone, that names nothing, a value it does not have, or one only v1 had', async () => {
        const { driver, test } = await started();
        await driver.refresh([
            source('gone', { kind: 'light', item: '99' }),
            source('none', {}),
            source('odd', { kind: 'light', item: '1', value: 'humidity' }),
            source('zone', { kind: 'zone', item: '81' }),
            source('daylight', { kind: 'sensor', item: '5', value: 'daylight' }),
        ]);

        expect(test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`)).toEqual([
            'gone: There is no light 99 on the bridge any more.',
            'none: choose a light, a room, a zone or a sensor',
            'odd: Shade Living has no humidity',
            // A room is not a zone.
            'zone: There is no zone 81 on the bridge any more.',
            'daylight: Hue\'s v2 API has no daylight sensor.',
        ]);
    });

    it('says a key the bridge no longer knows, for every source', async () => {
        const { driver, test } = await started(CONFIG, { answer: () => json({ errors: [{ description: 'unauthorized user' }], data: [] }, 403) });
        await driver.refresh([source('on', { kind: 'light', item: '1' })]);

        expect(test.failures[0]?.reason).toBe('The bridge no longer knows Tilez. Connect again.');
    });

    it('reads nothing before it is paired', async () => {
        const unpaired = await started({ host: '10.0.0.40' });
        await unpaired.driver.refresh([source('on', { kind: 'light', item: '1' })]);

        expect(unpaired.test.failures[0]?.reason).toBe('Pair with the bridge first: press its link button, then test the connection.');
        expect(unpaired.calls).toEqual([]);
    });

    it('learns the bridge\'s id itself for a connection kept without it, as its test would (HU-14, issue #41)', async () => {
        const old = await started({ host: 'http://10.0.0.40', key: 'test-key' });
        await old.driver.refresh([source('on', { kind: 'light', item: '1' })]);

        expect(old.test.failures).toEqual([]);
        expect(paths(old.calls)[0]).toBe('GET /api/config');
        expect(old.calls[0]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], anyName: true });
        // From then on, only that bridge.
        expect(old.calls[1]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], serverName: BRIDGE_ID });
        expect(old.test.notified).toContain('on');

        const silent = await started({ host: '10.0.0.40', key: 'test-key' }, { answer: (call) => (call.url.endsWith('/api/config') ? json({ name: 'Hue Bridge' }) : undefined) });
        await silent.driver.refresh([source('on', { kind: 'light', item: '1' })]);
        expect(silent.test.failures[0]?.reason).toBe('The bridge did not say its id.');
    });
});

describe('hue: commands (HU-20)', () => {
    it('sends a light\'s commands to it and a room\'s to its grouped light, then reads what changed again', async () => {
        const { driver, calls, test } = await started();
        const light = source('light', { kind: 'light', item: '1' });
        await driver.refresh([light]);
        calls.length = 0;

        expect(await driver.command('setColorTemperature', 2000, light)).toBe(true);
        expect(paths(calls)).toEqual([`PUT /clip/v2/resource/light/${LIGHT}`, 'GET /clip/v2/resource/light']);
        expect(calls[0]?.body).toEqual({ on: { on: true }, color_temperature: { mirek: 447 } });
        expect(calls[0]?.init.headers).toEqual({ 'hue-application-key': 'test-key', 'content-type': 'application/json' });
        expect(test.notified.at(-1)).toBe('light');

        calls.length = 0;
        expect(await driver.command('off', undefined, source('room', { kind: 'room', item: '81' }))).toBe(true);
        expect(paths(calls)[2]).toBe(`PUT /clip/v2/resource/grouped_light/${ROOM_GROUPED}`);
        expect(calls[2]?.body).toEqual({ on: { on: false } });
    });

    it('waits between commands to rooms as Signify asks, 1 a second', async () => {
        const { driver, sleeps } = await started();
        const room = source('room', { kind: 'room', item: ROOM });
        await driver.command('on', undefined, room);
        await driver.command('off', undefined, room);

        expect(sleeps).toHaveLength(1);
        expect(sleeps[0]).toBeGreaterThan(900);
    });

    it('recalls a room\'s scene, by its v2 id, its v1 id or its name; a sensor and an unknown command take nothing', async () => {
        const { driver, calls } = await started();
        const room = source('room', { kind: 'room', item: '81' });
        const scene = (await driver.describeSource(room)).commands.find((command) => command.name === 'scene');

        expect(scene?.argument?.values).toEqual([{ value: SCENE, label: 'Casa test blue' }]);
        for (const name of [SCENE, 'moXYf-PktLC9IRHp', 'Casa test blue']) {
            calls.length = 0;
            expect(await driver.command('scene', name, room)).toBe(true);
            expect(calls.find((call) => call.method === 'PUT')).toMatchObject({ url: `${BASE}/clip/v2/resource/scene/${SCENE}`, body: { recall: { action: 'active' } } });
        }
        await expect(driver.command('scene', undefined, room)).rejects.toThrow('Scene takes one of the room\'s scenes');
        await expect(driver.command('scene', 'Disco', room)).rejects.toThrow('Living room has no scene Disco');
        expect(await driver.command('scene', SCENE, source('light', { kind: 'light', item: '1' }))).toBe(false);
        expect(await driver.command('on', undefined, source('motion', { kind: 'sensor', item: '5' }))).toBe(false);
        expect(await driver.command('blink', undefined, source('light', { kind: 'light', item: '1' }))).toBe(false);
    });

    it('passes on the bridge\'s refusal', async () => {
        const { driver } = await started(CONFIG, { answer: (call) => (call.method === 'PUT' ? json({ errors: [{ description: 'device (light) is "soft off", command (.dimming.brightness) may not have effect' }], data: [] }) : undefined) });

        await expect(driver.command('setLevel', 50, source('light', { kind: 'light', item: '1' }))).rejects.toThrow('The bridge refused it: device (light) is "soft off"');
    });
});

describe('hue: the editor (M-2, M-3)', () => {
    it('offers the kinds with their counts, the items with their product, room and value, and the values', async () => {
        const { driver } = await started();

        expect(await driver.choices('kind', {})).toEqual([
            { value: 'light', label: 'Light', detail: '1 on the bridge' },
            { value: 'room', label: 'Room', detail: '1 on the bridge' },
            { value: 'zone', label: 'Zone', detail: '1 on the bridge' },
            { value: 'sensor', label: 'Sensor', detail: '2 on the bridge' },
        ]);
        expect(await driver.choices('item', { kind: 'light' })).toEqual([{ value: LIGHT, label: 'Shade Living', detail: 'Hue Essential lamp · Living room · now off', offers: ['light', 'onOff', 'level', 'number', 'text'] }]);
        expect((await driver.choices('item', { kind: 'zone' })).map((choice) => `${choice.label}: ${choice.detail}`)).toEqual(['Reading corner: 1 lights · now off']);
        expect((await driver.choices('item', { kind: 'sensor' })).map((choice) => `${choice.label}: ${choice.detail}`)).toEqual([
            'Dimmer: Hue dimmer switch · now 4 long press',
            'Hall sensor: Hue motion sensor · now on',
        ]);
        expect((await driver.choices('value', { kind: 'sensor', item: 'dev-hall' })).map((choice) => choice.value)).toEqual(['presence', 'temperature', 'lightLevel', 'battery']);
        expect((await driver.choices('value', { kind: 'room', item: '81' })).map((choice) => choice.value)).toEqual(['light', 'on', 'allOn', 'brightness']);
        // The whole light first, for a light tile (light-tile.md LT-3).
        expect((await driver.choices('value', { kind: 'light', item: LIGHT }))[0]).toEqual({ value: 'light', label: 'Light', detail: 'off · 100 % · 3571 K', gives: { kind: 'light' } });
        await expect(driver.choices('item', {})).rejects.toThrow('choose what first');
    });

    it('describes a light with what it can do and its own color temperature range, and a sensor with no commands', async () => {
        const { driver } = await started();
        const light = await driver.describeSource({ kind: 'light', item: '1', value: 'brightness' });

        expect(light.gives).toEqual({ kind: 'level', unit: '%' });
        expect(light.commands.map((command) => command.name)).toEqual(['on', 'off', 'setLevel', 'setColorTemperature', 'setColor']);
        expect(light.commands.find((command) => command.name === 'setColorTemperature')?.argument).toMatchObject({ min: 2237, max: 6536 });
        expect(await driver.describeSource({ kind: 'sensor', item: '6', value: 'temperature' })).toEqual({ gives: { kind: 'number', unit: '°C' }, label: 'Hall sensor', commands: [] });
    });
});

describe('hue: the connection\'s test and pairing (HU-14, HU-15, HU-21)', () => {
    it('says what the bridge has', async () => {
        const { driver } = await started();

        expect(await driver.test()).toEqual({ ok: true, detail: 'Hue Bridge: 1 lights, 1 rooms, 1 zones, 2 sensors.' });
    });

    it('learns the bridge id of a connection made before v2, from a bridge Signify signed, and returns it to keep', async () => {
        const { driver, calls } = await started({ host: '10.0.0.40', key: 'test-key' });

        expect(await driver.test()).toEqual({ ok: true, detail: 'Hue Bridge: 1 lights, 1 rooms, 1 zones, 2 sensors.', config: { bridgeId: BRIDGE_ID } });
        expect(calls[0]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], anyName: true });
        // From then on, the id is the name its certificate must carry.
        expect(calls[1]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], serverName: BRIDGE_ID });
    });

    it('refuses another bridge than the one it was paired with', async () => {
        const { driver } = await started({ ...CONFIG, bridgeId: '001788fffe000000' });

        expect(await driver.test()).toEqual({ ok: false, reason: 'This is another bridge than the one this connection was made for.' });
    });

    it('without a key, asks for the link button, then pairs and returns the key and the id', async () => {
        let pressed = false;
        const answer = (call: Call) : RecordedResponse | undefined =>
            call.method === 'POST' ? json(pressed ? [{ success: { username: 'new-key' } }] : [{ error: { type: 101, address: '', description: 'link button not pressed' } }]) : undefined;
        const { driver, calls } = await started({ host: '10.0.0.40' }, { answer });

        expect(await driver.test()).toEqual({ ok: false, reason: 'Press the link button on the bridge, then test again within 30 seconds.', waiting: true });
        expect(calls[1]).toMatchObject({ method: 'POST', url: `${BASE}/api`, body: { devicetype: 'casa#dashboard' } });
        expect(calls[1]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], serverName: BRIDGE_ID });
        pressed = true;
        expect(await driver.test()).toEqual({ ok: true, detail: 'Connected to Hue Bridge. Add the connection to keep it.', config: { key: 'new-key', bridgeId: BRIDGE_ID } });
    });

    it('says when pairing again would fix it: a key the bridge no longer knows (DS-4, HU-28)', async () => {
        const { driver } = await started(CONFIG, { answer: (call) => (call.url.endsWith('/clip/v2/resource/bridge') ? json({ errors: [{ description: 'unauthorized user' }], data: [] }, 403) : undefined) });

        expect(await driver.test()).toEqual({ ok: false, reason: 'The bridge no longer knows Tilez. Connect again.', needsPairing: true });
    });

    it('says a bridge without v2 is not supported', async () => {
        const { driver } = await started(CONFIG, { answer: (call) => (call.url.endsWith('/clip/v2/resource/bridge') ? { status: 404, body: '' } : undefined) });

        expect(await driver.test()).toEqual({ ok: false, reason: 'This is a first-generation, round Hue Bridge. Tilez needs the square one.' });
    });

    it('announces itself as _hue._tcp, filling the host', () => {
        expect(BUILT_IN_MANIFESTS.hue.discovery).toEqual({ mdns: '_hue._tcp', configField: 'host' });
    });
});

describe('hue: live, through the event stream (HU-18)', () => {
    it('opens the stream when refreshed, reads everything again, and applies updates as they come', async () => {
        const first = fakeStream();
        const { driver, test, calls, opened } = await started(CONFIG, { streams: [first.stream] });
        const light = source('light', { kind: 'light', item: '1', value: 'brightness' });
        const room = source('room', { kind: 'room', item: '81', value: 'on' });
        driver.register(light);
        driver.register(room);
        await driver.refresh([light, room]);
        await settle();

        expect(opened).toHaveLength(1);
        expect(opened[0]?.url).toBe(`${BASE}/eventstream/clip/v2`);
        expect(opened[0]?.init.headers).toEqual({ 'hue-application-key': 'test-key', accept: 'text/event-stream' });
        expect(opened[0]?.init.tls).toEqual({ ca: [...HUE_ROOT_CERTIFICATES], serverName: BRIDGE_ID });

        // Switched on at its own switch: only what changed comes, and only the light's source is told.
        const notifiedBefore = test.notified.length;
        first.send([{ type: 'update', data: [{ id: LIGHT, id_v1: '/lights/1', on: { on: true }, dimming: { brightness: 42.5 }, type: 'light' }] }]);
        expect(test.notified.slice(notifiedBefore)).toEqual(['light']);
        expect((await driver.read(light))?.[0]?.value).toBe(43);
        first.send([{ type: 'update', data: [{ id: ROOM_GROUPED, on: { on: true }, type: 'grouped_light' }] }]);
        expect(test.notified.at(-1)).toBe('room');
        expect((await driver.read(room))?.[0]?.value).toBe(true);

        // While the stream is up, a refresh asks the bridge nothing.
        calls.length = 0;
        await driver.refresh([light]);
        expect(calls).toEqual([]);
        await driver.dispose();
        await settle();
        expect(first.isClosed()).toBe(true);
    });

    it('polls while the stream is down, and opens it again, reading everything again', async () => {
        const first = fakeStream();
        const second = fakeStream();
        // The second stream is given out only later: until then, opening fails.
        const streams = [first.stream];
        const { driver, calls, opened, test, sleeps } = await started(CONFIG, { streams });
        const light = source('light', { kind: 'light', item: '1', value: 'on' });
        driver.register(light);
        await driver.refresh([light]);
        await settle();
        first.end('timed out after 540000 ms');
        await settle();
        calls.length = 0;
        await driver.refresh([light]);

        // Down: the refresh reads the light again; the driver tries again, waiting longer each time.
        expect(paths(calls)).toContain('GET /clip/v2/resource/light');
        expect(test.logs.at(-1)).toMatch(/^event stream: no stream; again in \d+ s$/);
        // The watch loop's 10 s left out: 1 s after the stream ended, then 2 and 4 after failures.
        expect(sleeps.filter((ms) => ms >= 1_000 && ms !== 10_000).slice(0, 3)).toEqual([1_000, 2_000, 4_000]);
        streams.push(second.stream);
        await settle(30);
        expect(opened.length).toBeGreaterThan(2);
        calls.length = 0;
        await driver.refresh([light]);
        expect(calls).toEqual([]);
        second.send([{ type: 'delete', data: [{ id: LIGHT, type: 'light' }] }]);
        await driver.refresh([light]);
        expect(test.failures.at(-1)?.reason).toBe('There is no light 1 on the bridge any more.');
        await driver.dispose();
    });

    it('logs a stream the bridge refuses, and keeps polling', async () => {
        const refused = fakeStream(403);
        const { driver, test } = await started(CONFIG, { streams: [refused.stream] });
        const light = source('light', { kind: 'light', item: '1', value: 'on' });
        driver.register(light);
        await driver.refresh([light]);
        await settle();

        expect(refused.isClosed()).toBe(true);
        expect(test.logs[0]).toBe('event stream: The bridge no longer knows Tilez. Connect again.; again in 1 s');
        expect((await driver.read(light))?.[0]?.value).toBe(false);
        await driver.dispose();
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formFor, readForm, startsFlows, type DataSource, type HostWebSocket, type HostWsMessage } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { HomeyDriver, IDLE_MS, WHITE } from '../src/homey.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import devicesFixture from './fixtures/homey/devices.json' with { type: 'json' };
import zonesFixture from './fixtures/homey/zones.json' with { type: 'json' };

// The Homey driver (docs/specs/homey-driver.md), against a real Homey's devices and zones as read
// on 2026-10-28, kept to what the driver reads (no settings). The key here is made up.

const CONFIG = { host: '10.0.0.60', key: 'made-up-key' };
const BASE = 'http://10.0.0.60';
const LIGHT = '23ee9305-c992-494e-a448-10af1084532b';
const SENSOR = '2d5451e0-7386-4f96-a81e-384e1ceee195';
const ANNA = '81a43191-c1e0-4121-a119-8c7c4dde5828';
const SYSTEM = { homeyModelName: 'Homey Pro (Early 2023)', homeyVersion: '13.5.3', cloudId: 'made-up-homey-id' };

const json = (body: unknown, status = 200) : RecordedResponse => ({ status, body: JSON.stringify(body) });

/** The devices as listed, with the light available (it was searching for its bridge when read). */
function devices(change?: (all: Record<string, Record<string, unknown>>) => void) : Record<string, Record<string, unknown>> {
    const all = JSON.parse(JSON.stringify(devicesFixture)) as Record<string, Record<string, unknown>>;
    all[LIGHT]!.available = true;
    change?.(all);
    return all;
}

/** Homey's socket, driven by the test: what the driver sends, and what it is sent. */
class FakeSocket implements HostWebSocket {
    readonly protocol = '';
    readonly sent: string[] = [];
    closed = false;
    #messages = new Set<(message: HostWsMessage) => void>();
    #closes = new Set<(reason?: string) => void>();

    async send(message: HostWsMessage) : Promise<void> {
        this.sent.push(String(message));
    }

    async close() : Promise<void> {
        this.closed = true;
        for (const listener of this.#closes) {
            listener('closed');
        }
    }

    onMessage(listener: (message: HostWsMessage) => void) : () => void {
        this.#messages.add(listener);
        return () => this.#messages.delete(listener);
    }

    onClose(listener: (reason?: string) => void) : () => void {
        this.#closes.add(listener);
        return () => this.#closes.delete(listener);
    }

    emit(message: string) : void {
        for (const listener of this.#messages) {
            listener(message);
        }
    }
}

function setup(answers: Record<string, RecordedResponse> = {}) {
    const sockets: FakeSocket[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.homey,
        config: CONFIG,
        http: {
            [`${BASE}/api/manager/system/`]: json(SYSTEM),
            [`${BASE}/api/manager/devices/device/`]: json(devices()),
            [`${BASE}/api/manager/zones/zone/`]: json(zonesFixture),
            ...answers,
        },
        ws: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
        },
    });
    const driver = new HomeyDriver();
    const light: DataSource = { id: 'light', device: LIGHT };
    const co2: DataSource = { id: 'co2', device: SENSOR, capability: 'measure_co2' };
    const dim: DataSource = { id: 'dim', device: LIGHT, capability: 'dim' };

    return { test, driver, light, co2, dim, sockets };
}

async function started(run: ReturnType<typeof setup>) : Promise<void> {
    await run.driver.init(CONFIG, run.test.host);
    for (const source of [run.light, run.co2, run.dim]) {
        run.driver.register(source);
    }
    await run.driver.refresh([run.light, run.co2, run.dim]);
}

describe('homey: reading (HO-2, HO-3)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('reads every device in one request, with the key as a bearer token', async () => {
        const run = setup();
        await started(run);

        const listing = run.test.requests.find((request) => request.url === `${BASE}/api/manager/devices/device/`);
        expect(listing?.init?.headers).toMatchObject({ Authorization: 'Bearer made-up-key' });
        expect(await run.driver.read(run.co2)).toEqual([{ value: 673 }]);
        expect(await run.driver.read(run.dim)).toEqual([{ value: 76 }]);
    });

    it("reads a whole light as the light tile's record, besides its capabilities (LT-1)", async () => {
        const run = setup();
        await started(run);

        const [reading] = (await run.driver.read(run.light))!;
        // light_temperature 0.62 of the way from cool 6500 K to warm 2200 K; no hue, so no color.
        expect(reading!.value).toMatchObject({ onoff: true, dim: 0.76, switch: 'on', level: 76, colorTemperature: Math.round(6500 - 0.62 * 4300), colorMode: 'CT' });
        expect(reading!.value).not.toHaveProperty('color');
        // A button is not read.
        expect(reading!.value).not.toHaveProperty('button.migrate_v3');
    });

    it('gives a color from hue and saturation', async () => {
        const run = setup({
            [`${BASE}/api/manager/devices/device/`]: json(devices((all) => {
                const caps = all[LIGHT]!.capabilitiesObj as Record<string, { value: unknown }>;
                caps.light_hue!.value = 2 / 3;
                caps.light_saturation!.value = 1;
                caps.light_mode!.value = 'color';
            })),
        });
        await started(run);

        expect((await run.driver.read(run.light))![0]!.value).toMatchObject({ color: '#0000ff', colorMode: 'RGB' });
    });

    it('fails a source whose device is not available, or gone, with Homey\'s words', async () => {
        const run = setup({ [`${BASE}/api/manager/devices/device/`]: json(devicesFixture) });
        await run.driver.init(CONFIG, run.test.host);
        await run.driver.refresh([run.light, { id: 'gone', device: 'nope' }, { id: 'none' }, { id: 'odd', device: SENSOR, capability: 'onoff' }]);

        expect(run.test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`)).toEqual([
            'light: Searching for Hue Bridge...',
            'gone: the Homey has no device nope',
            'none: the source names no "device"',
            'odd: ONE Indoor has no onoff',
        ]);
    });

    it('says a key the Homey refuses', async () => {
        const run = setup({ [`${BASE}/api/manager/devices/device/`]: json({ error: 'unauthorized' }, 401) });
        await started(run);

        expect(run.test.failures[0]?.reason).toBe('The Homey refused the API key: make one in Homey\'s settings (API keys) and enter it again.');
    });
});

describe('homey: commands (HO-4)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    const puts = (run: ReturnType<typeof setup>) : string[] => run.test.requests.filter((request) => request.init?.method === 'PUT').map((request) => `${request.url.slice(BASE.length)} ${String(request.init?.body)}`);
    const capability = (id: string, name: string) : string => `/api/manager/devices/device/${id}/capability/${name}`;
    const accepting = { [`${BASE}/api/manager/devices/device/${LIGHT}/capability/`]: { body: '' }, [`${BASE}/api/manager/devices/device/${ANNA}/capability/`]: { body: '' } };

    it("turns the light commands into the light's capabilities, and holds what they set", async () => {
        const run = setup(accepting);
        await started(run);

        expect(await run.driver.command('off', undefined, run.light)).toBe(true);
        expect(await run.driver.command('setLevel', 40, run.light)).toBe(true);
        expect(await run.driver.command('setLevel', 0, run.light)).toBe(true);
        expect(await run.driver.command('setColorTemperature', WHITE.cool, run.light)).toBe(true);
        expect(await run.driver.command('setColor', '#ff0000', run.light)).toBe(true);
        expect(puts(run)).toEqual([
            `${capability(LIGHT, 'onoff')} {"value":false}`,
            `${capability(LIGHT, 'dim')} {"value":0.4}`,
            `${capability(LIGHT, 'onoff')} {"value":false}`,
            `${capability(LIGHT, 'light_mode')} {"value":"temperature"}`,
            `${capability(LIGHT, 'light_temperature')} {"value":0}`,
            `${capability(LIGHT, 'light_mode')} {"value":"color"}`,
            `${capability(LIGHT, 'light_hue')} {"value":0}`,
            `${capability(LIGHT, 'light_saturation')} {"value":1}`,
        ]);
        expect((await run.driver.read(run.light))![0]!.value).toMatchObject({ switch: 'off', level: 40, color: '#ff0000', colorMode: 'RGB' });
        await expect(run.driver.command('setColor', 'red', run.light)).rejects.toThrow('#rrggbb');
    });

    it('reads a thermostat whole as one, and sets its mode where it has modes (device-roles.md DR-5, DR-6)', async () => {
        const withModes = devices((all) => {
            const capabilities = all[ANNA]!.capabilitiesObj as Record<string, unknown>;
            capabilities.thermostat_mode = { value: 'heat', type: 'enum', setable: true, getable: true, values: [{ id: 'heat', title: 'Heat' }, { id: 'off', title: 'Off' }] };
            all[ANNA]!.capabilities = [...(all[ANNA]!.capabilities as string[]), 'thermostat_mode'];
        });
        const run = setup({ ...accepting, [`${BASE}/api/manager/devices/device/`]: json(withModes) });
        await started(run);
        const anna: DataSource = { id: 'anna', device: ANNA };
        run.driver.register(anna);
        await run.driver.refresh([anna]);

        expect((await run.driver.read(anna))![0]!.value).toMatchObject({ temperature: 23, setpoint: 22, mode: 'heat', unit: '°C', target_temperature: 22 });
        expect((await run.driver.describeSource({ device: ANNA })).commands).toContainEqual({ name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: [{ value: 'heat', label: 'Heat' }, { value: 'off', label: 'Off' }] } });
        expect(await run.driver.command('set_mode', 'off', anna)).toBe(true);
        expect(puts(run)).toEqual([`${capability(ANNA, 'thermostat_mode')} {"value":"off"}`]);
        // The light has no modes.
        expect(await run.driver.command('set_mode', 'off', { id: 'light', device: LIGHT })).toBe(false);
    });

    it('sets any capability the device can set, by its id, and refuses others', async () => {
        const run = setup(accepting);
        await started(run);
        const anna: DataSource = { id: 'anna', device: ANNA };

        // The thermostat tile's command (tiles.md TP-6) sets the target temperature.
        expect(await run.driver.command('set_setpoint', 20.5, anna)).toBe(true);
        expect(await run.driver.command('target_temperature', '21.5', anna)).toBe(true);
        expect(await run.driver.command('location_preset', 'away', anna)).toBe(true);
        expect(puts(run)).toEqual([`${capability(ANNA, 'target_temperature')} {"value":20.5}`, `${capability(ANNA, 'target_temperature')} {"value":21.5}`, `${capability(ANNA, 'location_preset')} {"value":"away"}`]);
        expect(await run.driver.command('set_setpoint', undefined, { id: 'light', device: LIGHT })).toBe(false);
        expect(await run.driver.command('measure_temperature', 3, anna)).toBe(false);
        expect(await run.driver.command('on', undefined, anna)).toBe(false);
    });
});

describe('homey: live updates (HO-5)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('hand-shakes on the socket, subscribes to every device, and applies their changes at once', async () => {
        const run = setup();
        await started(run);
        await vi.advanceTimersByTimeAsync(0);
        const socket = run.sockets[0]!;

        socket.emit('0{"sid":"a","pingInterval":60000}');
        expect(socket.sent).toEqual(['40']);
        socket.emit('40{"sid":"b"}');
        expect(socket.sent[1]).toBe('421["handshakeClient",{"token":"made-up-key","homeyId":"made-up-homey-id"}]');
        socket.emit('431[null,{"namespace":"/api","success":true}]');
        expect(socket.sent[2]).toBe('40/api,');
        socket.emit('40/api,{"sid":"c"}');
        expect(socket.sent.slice(3)).toContain('42/api,2["subscribe","homey:manager:devices"]');
        expect(socket.sent.slice(3)).toContain(`42/api,4["subscribe","homey:device:${SENSOR}"]`);

        const before = run.test.notified.length;
        socket.emit(`42/api,["homey:device:${SENSOR}","capability",{"capabilityId":"measure_co2","value":701.5}]`);
        expect(await run.driver.read(run.co2)).toEqual([{ value: 701.5 }]);
        expect(run.test.notified.slice(before)).toEqual(['co2']);

        // Pings are answered.
        socket.emit('2');
        expect(socket.sent.at(-1)).toBe('3');
    });

    it('takes in a device changed or deleted, and closes the socket when the hub is not used', async () => {
        const run = setup();
        await started(run);
        await vi.advanceTimersByTimeAsync(0);
        const socket = run.sockets[0]!;
        socket.emit('0{}');
        socket.emit('40{}');
        socket.emit('431[null,{"namespace":"/api"}]');
        socket.emit('40/api,{}');

        const changed = devices()[LIGHT]!;
        (changed.capabilitiesObj as Record<string, { value: unknown }>).dim!.value = 0.1;
        socket.emit(`42/api,["homey:manager:devices","device.update",${JSON.stringify(changed)}]`);
        expect(await run.driver.read(run.dim)).toEqual([{ value: 10 }]);
        socket.emit(`42/api,["homey:manager:devices","device.delete",{"id":"${LIGHT}"}]`);
        expect(await run.driver.read(run.dim)).toBeNull();

        await vi.advanceTimersByTimeAsync(IDLE_MS + 20_000);
        expect(socket.closed).toBe(true);
    });
});

describe('homey: cameras (HO-14)', () => {
    // A made-up camera, as a real UniFi Protect camera was listed on 2026-11-19: a picture and
    // an RTSP video; and a WebRTC one, which has no address to give.
    const CAMERA = 'made-up-camera';
    const PICTURE_ID = 'made-up-picture';
    const VIDEO_ID = 'made-up-video';
    const PICTURE_URL = `${BASE}/api/image/${PICTURE_ID}`;
    const VIDEO_URL = `${BASE}/api/manager/videos/video/${VIDEO_ID}/video-url`;
    const STREAM = 'rtsp://10.0.0.1:7447/made-up-stream';
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const withCamera = (change?: (camera: Record<string, unknown>) => void) : RecordedResponse => json(devices((all) => {
        const camera: Record<string, unknown> = {
            id: CAMERA,
            name: 'G3 Flex',
            class: 'camera',
            capabilities: ['alarm_motion'],
            capabilitiesObj: { alarm_motion: { value: false, type: 'boolean', title: 'Motion alarm', getable: true, setable: false } },
            available: true,
            images: [{ type: 'camera', id: 'snapshot', title: 'G3 Flex', imageObj: { id: PICTURE_ID, url: `/api/image/${PICTURE_ID}` } }],
            videos: [
                { type: 'camera', id: 'snapshot', title: 'G3 Flex Video', videoObj: { id: VIDEO_ID, type: 'rtsp' } },
                { type: 'camera', id: 'talk', title: 'Talk', videoObj: { id: 'made-up-webrtc', type: 'webrtc' } },
            ],
        };
        change?.(camera);
        all[CAMERA] = camera;
    }));
    const picture: DataSource = { id: 'picture', device: CAMERA, capability: 'image:snapshot' };
    const video: DataSource = { id: 'video', device: CAMERA, capability: 'video:snapshot' };

    it('offers its live video and its picture, for the video and the image tile', async () => {
        const run = setup({ [`${BASE}/api/manager/devices/device/`]: withCamera() });
        await run.driver.init(CONFIG, run.test.host);

        expect((await run.driver.choices('device', {})).find((choice) => choice.value === CAMERA)?.offers).toEqual(['record', 'video', 'image', 'onOff']);
        const values = await run.driver.choices('capability', { device: CAMERA });
        expect(values.map((choice) => [choice.value, choice.label, choice.gives?.kind])).toEqual([
            ['video:snapshot', 'Live video', 'video'],
            ['image:snapshot', 'Picture', 'image'],
            ['alarm_motion', 'Motion alarm', 'onOff'],
        ]);
        expect((await run.driver.describeSource({ device: CAMERA, capability: 'video:snapshot' })).gives).toEqual({ kind: 'video' });
        expect((await run.driver.describeSource({ device: CAMERA, capability: 'image:snapshot' })).gives).toEqual({ kind: 'image' });
        // Read whole, it is its values, as any device.
        expect((await run.driver.describeSource({ device: CAMERA })).gives).toEqual({ kind: 'record' });
        // What it reads, in words, for a new tile's title (driver-setup DS-10): a value with the device's name.
        expect((await run.driver.describeSource({ device: CAMERA })).label).toBe('G3 Flex');
        expect((await run.driver.describeSource({ device: ANNA, capability: 'measure_temperature' })).label).toBe('Anna Temperature');
    });

    it('reads the picture with the key as a data: URL, and the video\'s address from Homey, at each refresh', async () => {
        const run = setup({
            [`${BASE}/api/manager/devices/device/`]: withCamera(),
            [PICTURE_URL]: { headers: { 'content-type': 'image/jpeg' }, body: JPEG },
            [VIDEO_URL]: json({ url: STREAM }),
        });
        await run.driver.init(CONFIG, run.test.host);
        run.driver.register(picture);
        run.driver.register(video);
        await run.driver.refresh([picture, video]);
        await run.driver.refresh([picture, video]);

        const asked = (url: string) => run.test.requests.filter((request) => request.url === url);
        expect(asked(PICTURE_URL)).toHaveLength(2);
        expect(asked(PICTURE_URL)[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer made-up-key' });
        expect(asked(VIDEO_URL)).toHaveLength(2);
        expect(await run.driver.read(picture)).toEqual([{ value: 'data:image/jpeg;base64,/9j/4AECAw==' }]);
        expect(await run.driver.read(video)).toEqual([{ value: STREAM }]);
        expect(run.test.notified).toEqual(expect.arrayContaining(['picture', 'video']));
        expect(run.test.failures).toEqual([]);
    });

    it('fails a source whose picture or address cannot be had, or that names neither, and asks nothing of a camera not available', async () => {
        const run = setup({
            [`${BASE}/api/manager/devices/device/`]: withCamera(),
            [PICTURE_URL]: json({ error: 'no image' }, 500),
            [VIDEO_URL]: json({}),
        });
        await run.driver.init(CONFIG, run.test.host);
        const talk: DataSource = { id: 'talk', device: CAMERA, capability: 'video:talk' };
        await run.driver.refresh([picture, video, talk]);

        expect(run.test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`)).toEqual([
            'picture: G3 Flex: no picture (answered 500)',
            'video: G3 Flex: no live video (Homey gave no address)',
            'talk: G3 Flex has no video:talk',
        ]);
        expect(await run.driver.read(video)).toEqual([{ value: null }]);

        const away = setup({ [`${BASE}/api/manager/devices/device/`]: withCamera((camera) => Object.assign(camera, { available: false, unavailableMessage: 'Camera offline' })) });
        await away.driver.init(CONFIG, away.test.host);
        await away.driver.refresh([picture, video]);
        expect(away.test.requests.filter((request) => request.url === PICTURE_URL || request.url === VIDEO_URL)).toEqual([]);
        expect(away.test.failures.map((failure) => failure.reason)).toEqual(['Camera offline', 'Camera offline']);
    });
});

describe('homey: the editor and the test (HO-1, HO-6)', () => {
    it('offers the devices with their class and room, and a device\'s values in Homey\'s order', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        const listed = await run.driver.choices('device', {});
        // A light is offered as one (device-roles.md DR-2); the plug, which only switches, as a record.
        expect(listed.find((choice) => choice.value === LIGHT)).toMatchObject({ label: 'Shade Living', offers: ['light', 'onOff', 'level', 'number', 'text'] });
        expect(listed.find((choice) => choice.label === 'Light |  Bar')?.offers).toEqual(expect.arrayContaining(['record', 'onOff']));
        expect(listed.find((choice) => choice.value === ANNA)?.detail).toMatch(/^thermostat/);
        const values = await run.driver.choices('capability', { device: LIGHT });
        expect(values.map((choice) => choice.value)).toEqual(['onoff', 'dim', 'light_hue', 'light_saturation', 'light_temperature', 'light_mode']);
        expect(values[1]).toMatchObject({ label: 'Dim level', detail: '76 %', gives: { kind: 'level', unit: '%' } });
    });

    it('takes a socket the user says has a light plugged in as a light (virtualClass)', async () => {
        const marked = devices();
        const socket = Object.values(marked).find((device) => device.name === 'Light |  Bar')!;
        Object.assign(socket, { virtualClass: 'light' });
        const run = setup({ [`${BASE}/api/manager/devices/device/`]: json(marked) });
        await run.driver.init(CONFIG, run.test.host);

        expect((await run.driver.describeSource({ device: socket.id })).gives).toEqual({ kind: 'light' });
    });

    it("describes a device's commands, the light's and each capability it can set", async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        const anna = await run.driver.describeSource({ device: ANNA });
        expect(anna.gives).toEqual({ kind: 'thermostat' });
        expect((await run.driver.describeSource({ device: LIGHT })).gives).toEqual({ kind: 'light' });
        expect(anna.commands).toEqual([
            { name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: '°C', min: 0, max: 30, step: 0.5 } },
            { name: 'target_temperature', label: 'Target temperature', argument: { kind: 'number', unit: '°C', min: 0, max: 30, step: 0.5 } },
            {
                name: 'location_preset',
                label: 'Scene',
                argument: { kind: 'text', values: [{ value: 'home', label: 'Home' }, { value: 'away', label: 'Away' }, { value: 'asleep', label: 'Night' }, { value: 'vacation', label: 'Vacation' }, { value: 'no_frost', label: 'Frost protection' }] },
            },
        ]);
        const light = await run.driver.describeSource({ device: LIGHT, capability: 'dim' });
        expect(light.gives).toEqual({ kind: 'level', unit: '%' });
        expect(light.commands.map((command) => command.name).slice(0, 5)).toEqual(['on', 'off', 'setLevel', 'setColorTemperature', 'setColor']);
    });

    it('tests the connection with the model, the version and the devices, and learns the id of the Homey (HO-9)', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.test()).toEqual({ ok: true, detail: 'Homey Pro (Early 2023), Homey 13.5.3: 6 devices.', config: { homeyId: 'made-up-homey-id' } });
    });

    it('checks the id of the Homey where the connection has one (HO-9)', async () => {
        const same = setup();
        await same.driver.init({ ...CONFIG, homeyId: 'Made-Up-Homey-Id' }, same.test.host);
        expect(await same.driver.test()).toEqual({ ok: true, detail: 'Homey Pro (Early 2023), Homey 13.5.3: 6 devices.' });

        const other = setup();
        await other.driver.init({ ...CONFIG, homeyId: 'another-homey' }, other.test.host);
        expect(await other.driver.test()).toEqual({ ok: false, reason: 'This is not the Homey this connection was made for (another-homey).' });
    });

    it('marks a refused key as one a new key fixes (DS-4)', async () => {
        const run = setup({ [`${BASE}/api/manager/system/`]: json({ error: 'unauthorized' }, 401) });
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.test()).toEqual({ ok: false, reason: "The Homey refused the API key: make one in Homey's settings (API keys) and enter it again.", needsPairing: true });
    });

    it('says in the editor what leaving the value out reads: the whole device, not "None" (the owner, 2026-10-28)', () => {
        const capability = readForm(BUILT_IN_MANIFESTS.homey.sourceSchema).alternatives?.[0]?.form.fields.find((field) => field.name === 'capability')?.schema;
        expect(capability?.['x-none']).toBe('The whole device');
        expect((BUILT_IN_MANIFESTS.hubitat.sourceSchema as { properties: Record<string, Record<string, unknown>> }).properties.attribute?.['x-none']).toBe('The whole device');
        expect((BUILT_IN_MANIFESTS.hue.sourceSchema as { properties: Record<string, Record<string, unknown>> }).properties.value?.['x-none']).toBe('The whole light');
    });

    it('announces itself as _homey._tcp, filling the host, and may open a socket', () => {
        expect(BUILT_IN_MANIFESTS.homey.discovery).toEqual({ mdns: '_homey._tcp', configField: 'host' });
        expect(BUILT_IN_MANIFESTS.homey.permissions).toMatchObject({ configHosts: ['host'], ws: true });
    });
});

describe('homey: logic variables (HO-17 to HO-20)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    // As a real Homey listed them on 2026-12-09, and a yes or no one, made up.
    const VOLUME = '466cbfc1-5c2a-4aea-a709-31964c1a3ddd';
    const TEXT = '8ab0c6a8-3091-446d-a420-9399fc3694cf';
    const AWAY = 'made-up-boolean-variable';
    const VARIABLES_LIST = {
        [VOLUME]: { id: VOLUME, name: 'volume', type: 'number', value: 20 },
        [TEXT]: { id: TEXT, name: 'text', type: 'string', value: 'Hello' },
        [AWAY]: { id: AWAY, name: 'away', type: 'boolean', value: false },
    };
    const withVariables = { [`${BASE}/api/manager/logic/variable/`]: json(VARIABLES_LIST) };
    const volume: DataSource = { id: 'volume', device: 'variables', capability: VOLUME };
    const away: DataSource = { id: 'away', device: 'variables', capability: AWAY };
    const all: DataSource = { id: 'all', device: 'variables' };
    const logicRequests = (run: ReturnType<typeof setup>) : number => run.test.requests.filter((request) => request.url.includes('/logic/')).length;

    async function withSources(run: ReturnType<typeof setup>, sources: DataSource[]) : Promise<void> {
        await run.driver.init(CONFIG, run.test.host);
        for (const source of sources) {
            run.driver.register(source);
        }
        await run.driver.refresh(sources);
    }

    it('reads a variable by its id, and all of them by name, asking for them only when a source names them', async () => {
        const run = setup(withVariables);
        await started(run);
        expect(logicRequests(run)).toBe(0);

        await withSources(run, [volume, away, all, run.co2]);
        expect(await run.driver.read(volume)).toEqual([{ value: 20 }]);
        expect(await run.driver.read(away)).toEqual([{ value: false }]);
        expect(await run.driver.read(all)).toEqual([{ value: { volume: 20, text: 'Hello', away: false } }]);
        expect(await run.driver.read(run.co2)).toEqual([{ value: 673 }]);
        expect(run.test.notified).toEqual(expect.arrayContaining(['volume', 'away', 'all']));
        expect(run.test.failures).toEqual([]);
    });

    it('fails a source that names a variable the Homey does not have', async () => {
        const run = setup(withVariables);
        await withSources(run, [{ id: 'gone', device: 'variables', capability: 'nope' }]);

        expect(run.test.failures).toEqual([{ sourceId: 'gone', reason: 'the Homey has no variable nope' }]);
    });

    it('tells a key that may not see Logic so, on the variables only (HO-20)', async () => {
        const run = setup({ [`${BASE}/api/manager/logic/variable/`]: json({ error: 'Missing Scopes' }, 403) });
        await withSources(run, [volume, run.co2]);

        expect(run.test.failures.map((failure) => failure.sourceId)).toEqual(['volume']);
        expect(run.test.failures[0]?.reason).toContain('may not see Homey\'s variables');
        expect(await run.driver.read(run.co2)).toEqual([{ value: 673 }]);

        // The editor's list of variables says so too; its list of devices comes as ever.
        await expect(run.driver.choices('capability', { device: 'variables' })).rejects.toThrow('may not see Homey\'s variables');
        expect((await run.driver.choices('device', {})).map((choice) => choice.value)).toContain(LIGHT);
    });

    it('offers each variable by its name with its value now, and none of them among the devices (HO-17)', async () => {
        const run = setup(withVariables);
        await run.driver.init(CONFIG, run.test.host);

        const devices = await run.driver.choices('device', {});
        expect(devices.map((choice) => choice.value)).toContain(LIGHT);
        expect(devices.map((choice) => choice.value)).not.toContain('variables');
        expect(logicRequests(run)).toBe(0);
        expect(await run.driver.choices('capability', { device: 'variables' })).toEqual([
            { value: VOLUME, label: 'volume', detail: '20', gives: { kind: 'number' } },
            { value: TEXT, label: 'text', detail: 'Hello', gives: { kind: 'text' } },
            { value: AWAY, label: 'away', detail: 'off', gives: { kind: 'onOff' } },
        ]);
    });

    it('describes a variable with the commands its type takes (HO-19)', async () => {
        const run = setup(withVariables);
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.describeSource({ device: 'variables', capability: VOLUME })).toEqual({ gives: { kind: 'number' }, label: 'volume', commands: [{ name: 'set', label: 'Set the variable', argument: { kind: 'number' } }] });
        expect((await run.driver.describeSource({ device: 'variables', capability: AWAY })).commands.map((command) => command.name)).toEqual(['on', 'off', 'set']);
        // All of them, for an action tile from before the form asked for one: each variable by its id.
        expect(await run.driver.describeSource({ device: 'variables' })).toEqual({
            gives: { kind: 'record' },
            label: 'Variables',
            commands: [
                { name: VOLUME, label: 'Set volume', argument: { kind: 'number' } },
                { name: TEXT, label: 'Set text', argument: { kind: 'text', isOptional: true } },
                { name: AWAY, label: 'Set away', argument: { kind: 'text', values: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] } },
            ],
        });
    });

    it('sets a variable with its value alone, as Homey takes it, and holds what it set (HO-19)', async () => {
        const run = setup({ ...withVariables, [`${BASE}/api/manager/logic/variable/${VOLUME}`]: json({}), [`${BASE}/api/manager/logic/variable/${AWAY}`]: json({}), [`${BASE}/api/manager/logic/variable/${TEXT}`]: json({}) });
        await withSources(run, [volume, away]);
        const text: DataSource = { id: 'text', device: 'variables', capability: TEXT };

        expect(await run.driver.command('set', '12.5', volume)).toBe(true);
        expect(await run.driver.command('on', undefined, away)).toBe(true);
        expect(await run.driver.command('set', 'false', away)).toBe(true);
        expect(await run.driver.command('set', 'Tilez', text)).toBe(true);
        const puts = run.test.requests.filter((request) => request.init?.method === 'PUT').map((request) => `${request.url.slice(BASE.length)} ${String(request.init?.body)}`);
        expect(puts).toEqual([
            `/api/manager/logic/variable/${VOLUME} {"value":12.5}`,
            `/api/manager/logic/variable/${AWAY} {"value":true}`,
            `/api/manager/logic/variable/${AWAY} {"value":false}`,
            `/api/manager/logic/variable/${TEXT} {"value":"Tilez"}`,
        ]);
        expect(await run.driver.read(volume)).toEqual([{ value: 12.5 }]);

        await expect(run.driver.command('set', 'loud', volume)).rejects.toThrow('volume takes a number');
        await expect(run.driver.command('set', '', volume)).rejects.toThrow('volume takes a number');
        expect(await run.driver.command('on', undefined, volume)).toBe(false);
        expect(await run.driver.command('set', 1, all)).toBe(false);
    });

    it('sets a variable named by the command, where the source names all of them (an action tile)', async () => {
        const run = setup({ ...withVariables, [`${BASE}/api/manager/logic/variable/${TEXT}`]: json({}) });
        await withSources(run, [all]);

        expect(await run.driver.command(TEXT, 'Tilez', all)).toBe(true);
        expect(run.test.requests.filter((request) => request.init?.method === 'PUT').map((request) => String(request.init?.body))).toEqual(['{"value":"Tilez"}']);
        expect(await run.driver.read(all)).toEqual([{ value: { volume: 20, text: 'Tilez', away: false } }]);
        expect(await run.driver.command('nope', 'x', all)).toBe(false);
    });

    it('subscribes to the variables on the socket, last, and applies their changes at once (HO-18)', async () => {
        const run = setup(withVariables);
        await withSources(run, [volume]);
        await vi.advanceTimersByTimeAsync(0);
        const socket = run.sockets[0]!;
        socket.emit('0{}');
        socket.emit('40{}');
        socket.emit('431[null,{"namespace":"/api"}]');
        socket.emit('40/api,{}');
        expect(socket.sent.at(-1)).toMatch(/^42\/api,\d+\["subscribe","homey:manager:logic"\]$/);

        const before = run.test.notified.length;
        socket.emit(`42/api,["homey:manager:logic","variable.update",{"id":"${VOLUME}","name":"volume","type":"number","value":35}]`);
        expect(await run.driver.read(volume)).toEqual([{ value: 35 }]);
        expect(run.test.notified.slice(before)).toEqual(['volume']);
        socket.emit(`42/api,["homey:manager:logic","variable.delete",{"id":"${VOLUME}"}]`);
        expect(await run.driver.read(volume)).toBeNull();
    });

    it('ignores the variables\' events while no source names them', async () => {
        const run = setup(withVariables);
        await started(run);
        await vi.advanceTimersByTimeAsync(0);
        const socket = run.sockets[0]!;
        socket.emit('0{}');
        socket.emit('40{}');
        socket.emit('431[null,{"namespace":"/api"}]');
        socket.emit('40/api,{}');

        socket.emit(`42/api,["homey:manager:logic","variable.update",{"id":"${VOLUME}","name":"volume","type":"number","value":35}]`);
        expect(await run.driver.read(volume)).toBeNull();
    });
});

describe('homey: starting flows (HO-21 to HO-27)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    const FLOW_PATH = `${BASE}/api/manager/flow/flow`;
    const ADVANCED_PATH = `${BASE}/api/manager/flow/advancedflow`;
    const FOLDER_PATH = `${BASE}/api/manager/flow/flowfolder`;
    // As a Homey lists them (2026-12-28), with made-up names: one that needs a tag is not `triggerable`.
    const flow = (id: string, name: string, more: Record<string, unknown> = {}) : Record<string, unknown> => ({ [id]: { id, name, folder: null, enabled: true, broken: false, triggerable: true, ...more } });
    const withFlows = {
        [FLOW_PATH]: json({ ...flow('f1', 'Good night'), ...flow('f2', 'Broadcast', { triggerable: false }), ...flow('f3', 'Holiday', { enabled: false }) }),
        [ADVANCED_PATH]: json(flow('a1', 'All off')),
        [`${FLOW_PATH}/f1/trigger`]: json({}),
        [`${ADVANCED_PATH}/a1/trigger`]: json({}),
    };
    const goodNight: DataSource = { id: 'night', flow: 'f1' };
    const allOff: DataSource = { id: 'off', flow: 'a1' };
    const starts = (run: ReturnType<typeof setup>) : string[] => run.test.requests.filter((request) => request.init?.method === 'POST').map((request) => request.url.slice(BASE.length));

    it('says in its form that it has flows, asked for apart from the device', () => {
        const form = readForm(BUILT_IN_MANIFESTS.homey.sourceSchema);

        expect(startsFlows(form)).toBe(true);
        expect((['reading', 'commands', 'both'] as const).flatMap((use) => formFor(form, use).fields.map((field) => field.name))).not.toContain('flow');
        // Under "Start a flow", only the flow is asked for, and it is needed.
        expect(formFor(form, 'starting').fields.map((field) => [field.name, field.isRequired])).toEqual([['flow', true]]);
    });

    it('lists both kinds that can be started and are enabled, by name, with their folder; not among the devices', async () => {
        const run = setup({
            ...withFlows,
            [FLOW_PATH]: json({ ...flow('f1', 'Good night', { folder: 'bedroom' }), ...flow('f2', 'Broadcast', { triggerable: false }), ...flow('f3', 'Holiday', { enabled: false }) }),
            [FOLDER_PATH]: json({ bedroom: { id: 'bedroom', name: 'Bedroom' } }),
        });
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.choices('flow', {})).toEqual([{ value: 'a1', label: 'All off', detail: 'advanced flow' }, { value: 'f1', label: 'Good night', detail: 'Bedroom' }]);
        expect((await run.driver.choices('device', {})).map((choice) => choice.label)).not.toContain('Flows');
    });

    it('describes a flow by its name, with one command', async () => {
        const run = setup(withFlows);
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.describeSource({ flow: 'f1' })).toEqual({ label: 'Good night', commands: [{ name: 'start', label: 'Start the flow' }] });
        await expect(run.driver.describeSource({ flow: 'gone' })).rejects.toThrow('no longer has this flow');
    });

    it('starts a flow with one request, each kind its own, knowing it from the first tap on', async () => {
        const run = setup(withFlows);
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.command('start', undefined, goodNight)).toBe(true);
        expect(await run.driver.command('start', undefined, allOff)).toBe(true);
        expect(await run.driver.command('on', undefined, allOff)).toBe(false);
        expect(starts(run)).toEqual(['/api/manager/flow/flow/f1/trigger', '/api/manager/flow/advancedflow/a1/trigger']);
        expect(run.test.requests.filter((request) => request.url === FLOW_PATH)).toHaveLength(1);
    });

    it('starts nothing for a flow that is gone or cannot be started', async () => {
        const run = setup(withFlows);
        await run.driver.init(CONFIG, run.test.host);

        await expect(run.driver.command('start', undefined, { id: 'x', flow: 'gone' })).rejects.toThrow('no longer has this flow');
        await expect(run.driver.command('start', undefined, { id: 'y', flow: 'f2' })).rejects.toThrow('can\'t be started');
        expect(starts(run)).toEqual([]);
    });

    it('does not start a flow a second time by itself when the Homey fails, and reads the flows again at the next tap', async () => {
        const run = setup({ ...withFlows, [`${FLOW_PATH}/f1/trigger`]: json({ error: 'made up' }, 500) });
        await run.driver.init(CONFIG, run.test.host);

        await expect(run.driver.command('start', undefined, goodNight)).rejects.toThrow('Good night was not confirmed as started');
        expect(starts(run)).toHaveLength(1);

        await expect(run.driver.command('start', undefined, goodNight)).rejects.toThrow('Good night');
        expect(starts(run)).toHaveLength(2);
        expect(run.test.requests.filter((request) => request.url === FLOW_PATH)).toHaveLength(2);
    });

    it('tells a key that may not see the flows, or not start them, so (HO-26)', async () => {
        const refused = json({ error: 'Missing Scopes' }, 403);
        const blind = setup({ [FLOW_PATH]: refused, [ADVANCED_PATH]: refused });
        await blind.driver.init(CONFIG, blind.test.host);
        await expect(blind.driver.choices('flow', {})).rejects.toThrow('may view and start flows');

        const seeing = setup({ ...withFlows, [`${FLOW_PATH}/f1/trigger`]: refused });
        await seeing.driver.init(CONFIG, seeing.test.host);
        await expect(seeing.driver.command('start', undefined, goodNight)).rejects.toThrow('may view and start flows');
    });

    it('asks nothing for a flow at a refresh, and says so, or the app would mark the tile as failing (HO-27)', async () => {
        const run = setup(withFlows);
        await run.driver.init(CONFIG, run.test.host);
        run.driver.register(goodNight);
        run.driver.register(run.co2);

        await run.driver.refresh([goodNight]);
        expect(run.test.requests).toEqual([]);
        expect(run.test.notified).toEqual(['night']);

        await run.driver.refresh([goodNight, run.co2]);
        expect(run.test.requests.some((request) => request.url.includes('/flow/'))).toBe(false);
        expect(run.test.failures).toEqual([]);
        expect(await run.driver.read(goodNight)).toEqual([]);
        expect(await run.driver.read(run.co2)).toEqual([{ value: 673 }]);
    });
});

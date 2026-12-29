import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, HostWebSocket, HostWsMessage } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { HomeAssistantDriver, IDLE_MS, callOf, commandsOf, entityOf, onHundredthOfCelsius, servicesOf } from '../src/home_assistant.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import servicesFixture from './fixtures/home_assistant/services.json' with { type: 'json' };
import statesFixture from './fixtures/home_assistant/states.json' with { type: 'json' };

// The Home Assistant driver (docs/specs/home-assistant-driver.md), against the test instance's
// entities and services as read on 2026-10-30, kept to a few entities and to the services of their
// domains. The token here is made up.

const CONFIG = { host: '10.0.0.22', token: 'made-up-token' };
const BASE = 'http://10.0.0.22:8123';
const LIGHT = 'light.living_room_shade_living';
const ANNA = 'climate.anna';
const CO2 = 'sensor.kitchen_indoor_airgradient_carbon_dioxide';
const LED = 'number.kitchen_indoor_airgradient_led_bar_brightness';
const HA_CONFIG = { version: '2026.10.4', location_name: 'Home', unit_system: { temperature: '°F' } };

type State = (typeof statesFixture)[number];

const json = (body: unknown, status = 200) : RecordedResponse => ({ status, body: JSON.stringify(body) });

function states(change?: (all: State[]) => void) : State[] {
    const all = JSON.parse(JSON.stringify(statesFixture)) as State[];
    change?.(all);
    return all;
}

const stateOf = (id: string, all: State[] = states()) : State => all.find((each) => each.entity_id === id)!;

/** Each entity's own `/api/states/<id>`, besides the list. */
function stateAnswers(all: State[]) : Record<string, RecordedResponse> {
    return Object.fromEntries([[`${BASE}/api/states`, json(all)], ...all.map((each) => [`${BASE}/api/states/${each.entity_id}`, json(each)])]);
}

/** Home Assistant's socket, driven by the test: what the driver sends, and what it is sent. */
class FakeSocket implements HostWebSocket {
    readonly protocol = '';
    readonly sent: Record<string, unknown>[] = [];
    closed = false;
    #messages = new Set<(message: HostWsMessage) => void>();
    #closes = new Set<(reason?: string) => void>();

    async send(message: HostWsMessage) : Promise<void> {
        this.sent.push(JSON.parse(String(message)) as Record<string, unknown>);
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

    emit(message: unknown) : void {
        for (const listener of this.#messages) {
            listener(JSON.stringify(message));
        }
    }
}

function setup(answers: Record<string, RecordedResponse> = {}, all: State[] = states()) {
    const sockets: FakeSocket[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.homeassistant,
        config: CONFIG,
        http: {
            [`${BASE}/api/config`]: json(HA_CONFIG),
            [`${BASE}/api/services`]: json(servicesFixture),
            [`${BASE}/api/template`]: { status: 200, body: `${LIGHT}\tLiving Room\n${ANNA}\t\n${CO2}\tKitchen\n` },
            ...stateAnswers(all),
            ...answers,
        },
        ws: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
        },
    });
    const driver = new HomeAssistantDriver();
    const light: DataSource = { id: 'light', entity: LIGHT };
    const co2: DataSource = { id: 'co2', entity: CO2 };
    const anna: DataSource = { id: 'anna', entity: ANNA };

    return { test, driver, light, co2, anna, sockets };
}

async function started(run: ReturnType<typeof setup>) : Promise<void> {
    await run.driver.init(CONFIG, run.test.host);
    for (const source of [run.light, run.co2, run.anna]) {
        run.driver.register(source);
    }
    await run.driver.refresh([run.light, run.co2, run.anna]);
}

const posts = (run: ReturnType<typeof setup>) : string[] => run.test.requests.filter((request) => request.init?.method === 'POST' && request.url.includes('/api/services/')).map((request) => `${request.url.slice(BASE.length)} ${String(request.init?.body)}`);

describe('homeassistant: the connection (HA-1)', () => {
    it('reaches an address on port 8123, an address with its own port, or a URL', async () => {
        for (const [host, port, url] of [['10.0.0.22', undefined, 'http://10.0.0.22:8123'], ['10.0.0.22', 8124, 'http://10.0.0.22:8124'], ['ha.local:9000', undefined, 'http://ha.local:9000'], ['https://ha.example.com/', undefined, 'https://ha.example.com']] as const) {
            const config = { host, token: 't', ...(port ? { port } : {}) };
            const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.homeassistant, config, http: { [url]: json(HA_CONFIG) } });
            const driver = new HomeAssistantDriver();
            await driver.init(config, test.host);
            await driver.test();

            expect(test.requests[0]?.url).toBe(`${url}/api/config`);
        }
    });

    it('says the version, the place and the number of entities; and a token refused', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.test()).toEqual({ ok: true, detail: `Home Assistant 2026.10.4, Home: ${statesFixture.length} entities.` });
        expect(run.test.requests[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer made-up-token' });

        const refused = setup({ [`${BASE}/api/config`]: json({ message: 'Unauthorized' }, 401) });
        await refused.driver.init(CONFIG, refused.test.host);
        expect(await refused.driver.test()).toEqual({ ok: false, reason: 'Home Assistant refused the token: make a long-lived access token in your profile (Security) and enter it again.', needsPairing: true });
    });

    it('is found by its service type, which fills the host', () => {
        expect(BUILT_IN_MANIFESTS.homeassistant.discovery).toEqual({ mdns: '_home-assistant._tcp', configField: 'host' });
        expect(BUILT_IN_MANIFESTS.homeassistant.permissions.ws).toBe(true);
    });
});

describe('homeassistant: reading (HA-2, HA-3)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('reads a few entities one by one, a sensor\'s state as a number, and an attribute as it is', async () => {
        const run = setup();
        await started(run);

        expect(run.test.requests.map((request) => request.url)).toEqual(expect.arrayContaining([`${BASE}/api/states/${LIGHT}`, `${BASE}/api/states/${CO2}`, `${BASE}/api/states/${ANNA}`]));
        expect(run.test.requests.map((request) => request.url)).not.toContain(`${BASE}/api/states`);
        expect(await run.driver.read(run.co2)).toEqual([{ value: 754 }]);
        expect(await run.driver.read({ id: 'kelvin', entity: LIGHT, attribute: 'color_temp_kelvin' })).toEqual([{ value: 3571 }]);
        // An attribute the entity does not have now: no value.
        expect(await run.driver.read({ id: 'hs', entity: LIGHT, attribute: 'nothing' })).toEqual([{ value: null }]);
        expect(run.test.notified).toEqual(expect.arrayContaining(['light', 'co2', 'anna']));
    });

    it('reads many entities at once', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);
        const sources = statesFixture.map((each, index) : DataSource => ({ id: `s${index}`, entity: each.entity_id }));
        for (const source of sources) {
            run.driver.register(source);
        }
        await run.driver.refresh(sources);

        expect(run.test.requests.filter((request) => request.url.startsWith(`${BASE}/api/states`)).map((request) => request.url)).toEqual([`${BASE}/api/states`]);
        expect(await run.driver.read(sources[0]!)).not.toBeNull();
    });

    it("reads a whole light as the light tile's record, beside its state and attributes (LT-1)", async () => {
        const run = setup();
        await started(run);

        expect((await run.driver.read(run.light))![0]!.value).toMatchObject({ state: 'on', brightness: 255, switch: 'on', level: 100, colorTemperature: 3571, colorMode: 'CT', color: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    });

    it('reads a thermostat with a range as one: the low end in heat_cool, the high end in cool, in °F (DR-5, DR-7)', async () => {
        const run = setup();
        await started(run);

        expect((await run.driver.read(run.anna))![0]!.value).toMatchObject({ temperature: 73, setpoint: 72, mode: 'heat_cool', state: 'idle', unit: '°F', preset_mode: 'home' });

        const cooling = states((all) => {
            stateOf(ANNA, all).state = 'cool';
        });
        const cool = setup({}, cooling);
        await started(cool);
        expect((await cool.driver.read(cool.anna))![0]!.value).toMatchObject({ setpoint: 86 });
    });

    it('reads on and off as they are, and unknown as no value', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);
        const motion: DataSource = { id: 'motion', entity: 'binary_sensor.patio_motion' };
        const scene: DataSource = { id: 'scene', entity: 'scene.living_room_living_room_casa_test_blue' };
        const backup: DataSource = { id: 'backup', entity: 'sensor.backup_backup_manager_state' };
        await run.driver.refresh([motion, scene, backup]);

        expect(await run.driver.read(motion)).toEqual([{ value: 'on' }]);
        expect(await run.driver.read(scene)).toEqual([{ value: null }]);
        expect(await run.driver.read(backup)).toEqual([{ value: 'idle' }]);
    });

    it('fails a source whose entity is unavailable, or not there', async () => {
        const run = setup({ [`${BASE}/api/states/light.gone`]: json({ message: 'Entity not found.' }, 404) });
        await run.driver.init(CONFIG, run.test.host);
        await run.driver.refresh([{ id: 'bass', entity: 'number.living_room_bass' }, { id: 'gone', entity: 'light.gone' }, { id: 'none' }]);

        expect(run.test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`)).toEqual([
            'bass: Living Room Bass is not available',
            'gone: Home Assistant has no entity light.gone',
            'none: the source names no "entity"',
        ]);
    });
});

describe('homeassistant: commands (HA-4)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    const accepting = { [`${BASE}/api/services/`]: json([]) };

    it('turns the light commands into light services, within its range', async () => {
        const run = setup(accepting);
        await started(run);

        for (const [name, arg] of [['off', undefined], ['on', undefined], ['setLevel', 40], ['setLevel', 0], ['setColorTemperature', 10_000], ['setColor', '#0000ff']] as const) {
            expect(await run.driver.command(name, arg, run.light)).toBe(true);
        }
        expect(posts(run)).toEqual([
            `/api/services/light/turn_off {"entity_id":"${LIGHT}"}`,
            `/api/services/light/turn_on {"entity_id":"${LIGHT}"}`,
            `/api/services/light/turn_on {"entity_id":"${LIGHT}","brightness_pct":40}`,
            `/api/services/light/turn_off {"entity_id":"${LIGHT}"}`,
            `/api/services/light/turn_on {"entity_id":"${LIGHT}","color_temp_kelvin":6535}`,
            `/api/services/light/turn_on {"entity_id":"${LIGHT}","hs_color":[240,100]}`,
        ]);
        await expect(run.driver.command('setColor', 'blue', run.light)).rejects.toThrow('#rrggbb');
    });

    it('takes in the states a call changed', async () => {
        const off = { ...stateOf(LIGHT), state: 'off', attributes: { ...stateOf(LIGHT).attributes, brightness: null, color_mode: null } };
        const run = setup({ [`${BASE}/api/services/light/turn_off`]: json([off]) });
        await started(run);
        const before = run.test.notified.length;

        await run.driver.command('off', undefined, run.light);
        expect((await run.driver.read(run.light))![0]!.value).toMatchObject({ switch: 'off' });
        expect(run.test.notified.slice(before)).toEqual(['light']);
    });

    it('sets the end of a range that applies, keeping the other, and the mode (DR-6, DR-7)', async () => {
        const run = setup(accepting);
        await started(run);

        expect(await run.driver.command('set_setpoint', 71.5, run.anna)).toBe(true);
        expect(await run.driver.command('set_mode', 'auto', run.anna)).toBe(true);
        expect(posts(run)).toEqual([
            // On a whole hundredth of a °C, as the instance is in °F (QHA-1): 21.94 °C.
            `/api/services/climate/set_temperature {"entity_id":"${ANNA}","target_temp_low":71.492,"target_temp_high":86}`,
            `/api/services/climate/set_hvac_mode {"entity_id":"${ANNA}","hvac_mode":"auto"}`,
        ]);
        await expect(run.driver.command('set_setpoint', 'warm', run.anna)).rejects.toThrow('a number of degrees');

        // Plugwise's refusal, in Home Assistant's words.
        const refusing = setup({ [`${BASE}/api/services/climate/set_hvac_mode`]: json({ message: 'Failed setting HVACMode, set a schedule first' }, 500) });
        await started(refusing);
        await expect(refusing.driver.command('set_mode', 'auto', refusing.anna)).rejects.toThrow('Home Assistant: Failed setting HVACMode, set a schedule first');
        expect(await run.driver.command('set_setpoint', 70, run.light)).toBe(false);
    });

    it('sends a °F set point that Home Assistant turns into a whole hundredth of a °C (QHA-1)', () => {
        // As Home Assistant's log showed them refused: 73 °F as 22.777778 °C, 70 °F as 21.111111 °C.
        expect(onHundredthOfCelsius(73)).toBe(73.004);
        expect(onHundredthOfCelsius(70)).toBe(69.998);
        expect(onHundredthOfCelsius(70.7)).toBe(70.7);
        for (const fahrenheit of [73, 70, 71, 72.1, 69.5]) {
            const celsius = (onHundredthOfCelsius(fahrenheit) - 32) / 1.8;
            expect(Math.abs(celsius * 100 - Math.round(celsius * 100))).toBeLessThan(1e-6);
            expect(Math.abs(onHundredthOfCelsius(fahrenheit) - fahrenheit)).toBeLessThan(0.01);
        }
    });

    it('leaves out a value its service does not require, such as an alarm\'s code', () => {
        const alarm = entityOf({ entity_id: 'alarm_control_panel.home', state: 'disarmed', attributes: {} })!;
        const services = servicesOf([{
            domain: 'alarm_control_panel',
            services: {
                alarm_arm_away: { target: { entity: [{ domain: ['alarm_control_panel'] }] }, fields: { code: { selector: { text: null } } } },
                made_up: { target: { entity: [{ domain: ['alarm_control_panel'] }] }, fields: { value: { required: true, selector: { text: null } } } },
            },
        }]);

        expect(commandsOf(alarm, services, '°C')).toEqual([
            { name: 'alarm_arm_away', label: 'Alarm arm away', argument: { kind: 'text', isOptional: true } },
            { name: 'made_up', label: 'Made up', argument: { kind: 'text' } },
        ]);
        expect(callOf(alarm, services, 'alarm_arm_away', undefined, '°C')).toEqual({ domain: 'alarm_control_panel', service: 'alarm_arm_away', data: {} });
        expect(callOf(alarm, services, 'alarm_arm_away', '1234', '°C')).toMatchObject({ data: { code: '1234' } });
    });

    it("describes a thermostat's commands: its role's, then its domain's services that target it", async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        const anna = await run.driver.describeSource({ entity: ANNA });
        expect(anna.gives).toEqual({ kind: 'thermostat' });
        // What it reads, in words, for a new tile's title (driver-setup DS-10).
        expect(anna.label).toBe('Anna');
        expect(anna.commands).toContainEqual({ name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: '°F', min: 39, max: 86, step: 0.1 } });
        expect(anna.commands).toContainEqual({ name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: [{ value: 'auto', label: 'Auto' }, { value: 'heat_cool', label: 'Heat and cool' }] } });
        expect(anna.commands).toContainEqual({ name: 'set_preset_mode', label: 'Set preset mode', argument: { kind: 'text', values: ['asleep', 'away', 'vacation', 'no_frost', 'home'].map((value) => ({ value, label: value })) } });
        const names = anna.commands.map((command) => command.name);
        // The Anna has a range and presets (supported_features 18): no humidity, no fan modes;
        // set_temperature takes more than one value.
        expect(names).not.toContain('set_humidity');
        expect(names).not.toContain('set_fan_mode');
        expect(names).not.toContain('set_temperature');
    });

    it("offers each service of an entity's domain with its argument from the entity, and calls it", async () => {
        const run = setup(accepting);
        await run.driver.init(CONFIG, run.test.host);
        const led: DataSource = { id: 'led', entity: LED };
        const schedule: DataSource = { id: 'schedule', entity: 'select.anna_thermostat_schedule' };
        const button: DataSource = { id: 'button', entity: 'button.kitchen_indoor_airgradient_test_led_bar' };

        expect((await run.driver.describeSource({ entity: LED })).commands).toEqual([{ name: 'set_value', label: 'Set value', argument: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } }]);
        expect((await run.driver.describeSource({ entity: 'select.anna_thermostat_schedule' })).commands).toContainEqual({ name: 'select_option', label: 'Select option', argument: { kind: 'text', values: [{ value: 'off', label: 'off' }, { value: 'Thermostat schedule', label: 'Thermostat schedule' }] } });
        expect((await run.driver.describeSource({ entity: 'switch.opentherm_cooling' })).commands.map((command) => command.name)).toEqual(['on', 'off', 'turn_off', 'turn_on', 'toggle']);

        expect(await run.driver.command('set_value', '20', led)).toBe(true);
        expect(await run.driver.command('select_option', 'off', schedule)).toBe(true);
        expect(await run.driver.command('press', undefined, button)).toBe(true);
        expect(await run.driver.command('reload', undefined, button)).toBe(false);
        expect(posts(run)).toEqual([
            `/api/services/number/set_value {"entity_id":"${LED}","value":20}`,
            '/api/services/select/select_option {"entity_id":"select.anna_thermostat_schedule","option":"off"}',
            '/api/services/button/press {"entity_id":"button.kitchen_indoor_airgradient_test_led_bar"}',
        ]);
    });
});

describe('homeassistant: cameras (HA-7)', () => {
    const CAMERA = 'camera.garden';
    // A made-up camera, as the instance's UniFi Protect cameras are listed (none is in the fixtures: they carry a token).
    const withCamera = (state = 'idle') : State[] => states((all) => {
        all.push({ entity_id: CAMERA, state, attributes: { access_token: 'made-up-camera-token', entity_picture: `/api/camera_proxy/${CAMERA}?token=made-up-camera-token`, friendly_name: 'Garden camera', supported_features: 2 }, last_changed: '', last_updated: '' } as unknown as State);
    });
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

    it('gives a camera as an image: its still now, fetched with the token, as a data: URL', async () => {
        let asked = 0;
        const run = setup({ [`${BASE}/api/camera_proxy/${CAMERA}`]: { headers: { 'content-type': 'image/jpeg' }, body: JPEG } }, withCamera());
        await run.driver.init(CONFIG, run.test.host);
        const camera: DataSource = { id: 'camera', entity: CAMERA };
        run.driver.register(camera);

        expect((await run.driver.describeSource({ entity: CAMERA })).gives).toEqual({ kind: 'image' });
        // A still, and a stream (supported_features 2: HA-8).
        expect((await run.driver.choices('entity', {})).find((choice) => choice.value === CAMERA)?.offers).toEqual(['image', 'video']);
        // Its token is not offered as an attribute; only its live video is.
        expect((await run.driver.choices('attribute', { entity: CAMERA })).map((choice) => choice.value)).toEqual(['stream']);

        for (const _ of [1, 2]) {
            await run.driver.refresh([camera]);
            asked++;
        }
        const pictures = run.test.requests.filter((request) => request.url === `${BASE}/api/camera_proxy/${CAMERA}`);
        expect(pictures).toHaveLength(asked);
        expect(pictures[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer made-up-token' });
        expect(await run.driver.read(camera)).toEqual([{ value: 'data:image/jpeg;base64,/9j/4AECAw==' }]);
        expect(run.test.notified).toContain('camera');
        // An attribute of the camera is read as any other's, without a picture.
        expect(await run.driver.read({ id: 'name', entity: CAMERA, attribute: 'friendly_name' })).toEqual([{ value: 'Garden camera' }]);
    });

    it("offers a camera's live video for the video tile, its address asked for over the WebSocket (HA-8, video-hls.md VH-7)", async () => {
        vi.useFakeTimers({ now: 1_000_000 });
        try {
            const run = setup({}, withCamera());
            await run.driver.init(CONFIG, run.test.host);

            expect((await run.driver.choices('entity', {})).find((choice) => choice.value === CAMERA)?.offers).toEqual(['image', 'video']);
            expect((await run.driver.choices('attribute', { entity: CAMERA }))[0]).toEqual({ value: 'stream', label: 'Live video', detail: "the camera's stream, for the video tile", gives: { kind: 'video' } });
            expect((await run.driver.describeSource({ entity: CAMERA, attribute: 'stream' })).gives).toEqual({ kind: 'video' });

            const video: DataSource = { id: 'video', entity: CAMERA, attribute: 'stream' };
            run.driver.register(video);
            const refreshed = run.driver.refresh([video]);
            await vi.advanceTimersByTimeAsync(0);
            // The live socket and the question's own (the live one is not signed in yet): both sign in.
            for (const socket of run.sockets) {
                socket.emit({ type: 'auth_required' });
                socket.emit({ type: 'auth_ok' });
            }
            const asking = run.sockets.find((socket) => socket.sent.some((message) => message.type === 'camera/stream'))!;
            const question = asking.sent.find((message) => message.type === 'camera/stream')!;
            expect(question).toMatchObject({ entity_id: CAMERA, format: 'hls' });
            asking.emit({ id: question.id, type: 'result', success: true, result: { url: '/api/hls/made-up/master_playlist.m3u8' } });
            await refreshed;

            expect(await run.driver.read(video)).toEqual([{ value: `${BASE}/api/hls/made-up/master_playlist.m3u8` }]);
            expect(run.test.failures).toEqual([]);

            // Refused: the source fails with Home Assistant's words.
            const again = run.driver.refresh([video]);
            await vi.advanceTimersByTimeAsync(0);
            const live = run.sockets.find((socket) => socket.sent.filter((message) => message.type === 'camera/stream').length > (socket === asking ? 1 : 0))!;
            const refused = live.sent.filter((message) => message.type === 'camera/stream').at(-1)!;
            live.emit({ id: refused.id, type: 'result', success: false, error: { code: 'start_stream_failed', message: 'Garden camera does not support play stream service' } });
            await again;
            expect(run.test.failures.map((failure) => failure.reason)).toEqual(['Garden camera: no live video (Garden camera does not support play stream service)']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('fails a camera whose still cannot be had, or that is unavailable, without asking it', async () => {
        const run = setup({ [`${BASE}/api/camera_proxy/${CAMERA}`]: { status: 500, body: '' } }, withCamera());
        await run.driver.init(CONFIG, run.test.host);
        await run.driver.refresh([{ id: 'camera', entity: CAMERA }]);
        expect(run.test.failures.map((failure) => failure.reason)).toEqual(['Garden camera: no picture (answered 500)']);

        const off = setup({}, withCamera('unavailable'));
        await off.driver.init(CONFIG, off.test.host);
        await off.driver.refresh([{ id: 'camera', entity: CAMERA }]);
        expect(off.test.failures.map((failure) => failure.reason)).toEqual(['Garden camera is not available']);
        expect(off.test.requests.map((request) => request.url)).not.toContain(`${BASE}/api/camera_proxy/${CAMERA}`);
    });
});

describe('homeassistant: live updates (HA-5)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    async function connected(run: ReturnType<typeof setup>) : Promise<FakeSocket> {
        await started(run);
        await vi.advanceTimersByTimeAsync(0);
        const socket = run.sockets[0]!;
        socket.emit({ type: 'auth_required', ha_version: '2026.10.4' });
        socket.emit({ type: 'auth_ok', ha_version: '2026.10.4' });

        return socket;
    }

    it('authenticates, subscribes to the sources\' entities, and applies their changes at once', async () => {
        const run = setup();
        const socket = await connected(run);

        expect(socket.sent[0]).toEqual({ type: 'auth', access_token: 'made-up-token' });
        expect(socket.sent[1]).toEqual({ id: 1, type: 'subscribe_entities', entity_ids: [ANNA, LIGHT, CO2].sort() });

        const co2 = stateOf(CO2);
        socket.emit({ id: 1, type: 'event', event: { a: { [CO2]: { s: co2.state, a: co2.attributes, lc: 1 } } } });
        const before = run.test.notified.length;
        socket.emit({ id: 1, type: 'event', event: { c: { [CO2]: { '+': { s: '801', lc: 2 } } } } });
        expect(await run.driver.read(run.co2)).toEqual([{ value: 801 }]);
        expect(run.test.notified.slice(before)).toEqual(['co2']);

        // An attribute removed, and an entity gone.
        const light = stateOf(LIGHT);
        socket.emit({ id: 1, type: 'event', event: { a: { [LIGHT]: { s: 'on', a: light.attributes } } } });
        socket.emit({ id: 1, type: 'event', event: { c: { [LIGHT]: { '+': { s: 'off', a: { color_mode: null } }, '-': { a: ['brightness'] } } } } });
        expect((await run.driver.read(run.light))![0]!.value).not.toHaveProperty('brightness');
        expect((await run.driver.read(run.light))![0]!.value).toMatchObject({ switch: 'off' });
        socket.emit({ id: 1, type: 'event', event: { r: [LIGHT] } });
        expect(await run.driver.read(run.light)).toBeNull();
    });

    it('reads over HTTP only what the socket does not deliver, and subscribes again for a new source', async () => {
        const run = setup();
        const socket = await connected(run);
        const all = states();
        socket.emit({ id: 1, type: 'event', event: { a: Object.fromEntries([ANNA, LIGHT, CO2].map((id) => [id, { s: stateOf(id, all).state, a: stateOf(id, all).attributes }])) } });

        const before = run.test.requests.length;
        await run.driver.refresh([run.light, run.co2, run.anna]);
        expect(run.test.requests.slice(before).filter((request) => request.url.includes('/api/states'))).toEqual([]);

        const led: DataSource = { id: 'led', entity: LED };
        run.driver.register(led);
        await run.driver.refresh([led]);
        expect(socket.sent.slice(-2)).toEqual([{ id: 2, type: 'unsubscribe_events', subscription: 1 }, { id: 3, type: 'subscribe_entities', entity_ids: [ANNA, LIGHT, LED, CO2].sort() }]);
        expect(run.test.requests.slice(before).map((request) => request.url)).toContain(`${BASE}/api/states/${LED}`);
    });

    it('pings, closes a connection that does not answer, and closes when the instance is not used', async () => {
        const run = setup();
        const socket = await connected(run);

        await vi.advanceTimersByTimeAsync(10_000);
        const ping = socket.sent.find((message) => message.type === 'ping');
        expect(ping).toBeDefined();
        socket.emit({ id: ping!.id, type: 'pong' });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(socket.closed).toBe(false);
        // No answer to the next one: the connection is dead, and a new one is opened.
        await vi.advanceTimersByTimeAsync(10_000);
        expect(socket.closed).toBe(true);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(run.sockets).toHaveLength(2);

        await vi.advanceTimersByTimeAsync(IDLE_MS + 20_000);
        expect(run.sockets[1]!.closed).toBe(true);
    });

    it('says a token the socket refuses, and closes', async () => {
        const run = setup();
        await started(run);
        await vi.advanceTimersByTimeAsync(0);
        run.sockets[0]!.emit({ type: 'auth_invalid', message: 'Invalid access token or password' });

        expect(run.sockets[0]!.closed).toBe(true);
        expect(run.test.logs).toContain('websocket: the token was refused (Invalid access token or password)');
    });
});

describe('homeassistant: the editor (HA-6)', () => {
    it('offers the entities by name with their domain and area, marked with what they give', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        const listed = await run.driver.choices('entity', {});
        expect(listed.find((choice) => choice.value === LIGHT)).toMatchObject({ label: 'Shade Living', detail: 'light · Living Room', offers: expect.arrayContaining(['light', 'number']) });
        expect(listed.find((choice) => choice.value === ANNA)).toMatchObject({ detail: 'climate', offers: expect.arrayContaining(['thermostat']) });
        expect(listed.find((choice) => choice.value === 'switch.opentherm_cooling')?.offers).toEqual(['onOff']);
        expect(listed.find((choice) => choice.value === 'number.living_room_bass')?.detail).toBe('number · not available');
        expect(listed.map((choice) => choice.label)).toEqual([...listed.map((choice) => choice.label)].sort((a, b) => a.localeCompare(b)));
    });

    it("offers as switching only what switches: not a true or false attribute, a select's option 'off', nor an effect", async () => {
        const marked = states((all) => {
            stateOf('sensor.backup_backup_manager_state', all).attributes = { ...stateOf('sensor.backup_backup_manager_state', all).attributes, rising: true } as never;
        });
        const run = setup({}, marked);
        await run.driver.init(CONFIG, run.test.host);

        expect((await run.driver.choices('entity', {})).find((choice) => choice.value === 'sensor.backup_backup_manager_state')?.offers).toEqual(['text']);
        expect((await run.driver.choices('attribute', { entity: LIGHT })).find((choice) => choice.value === 'effect_list')?.gives).toEqual({ kind: 'text' });
        expect((await run.driver.choices('attribute', { entity: LIGHT })).find((choice) => choice.value === 'effect')?.gives).toEqual({ kind: 'text' });
        // A select whose option is 'off', and a water heater off, do not switch.
        expect((await run.driver.describeSource({ entity: 'select.anna_thermostat_schedule' })).gives).toEqual({ kind: 'text' });
        expect((await run.driver.describeSource({ entity: 'water_heater.opentherm_domestic_hot_water' })).gives).toEqual({ kind: 'text' });
        expect((await run.driver.describeSource({ entity: 'switch.opentherm_cooling' })).gives).toEqual({ kind: 'onOff' });
    });

    it("offers an entity's attributes with their values and units, not how it is shown", async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        const attributes = await run.driver.choices('attribute', { entity: ANNA });
        expect(attributes.find((choice) => choice.value === 'current_temperature')).toMatchObject({ label: 'Current temperature', detail: '73 °F', gives: { kind: 'number', unit: '°F' } });
        expect(attributes.map((choice) => choice.value)).not.toContain('friendly_name');
        expect(attributes.map((choice) => choice.value)).not.toContain('supported_features');
        expect((await run.driver.choices('attribute', { entity: 'weather.forecast_home' })).find((choice) => choice.value === 'pressure')?.gives).toEqual({ kind: 'number', unit: 'inHg' });
        expect((await run.driver.describeSource({ entity: CO2 })).gives).toEqual({ kind: 'number', unit: 'ppm' });
    });
});

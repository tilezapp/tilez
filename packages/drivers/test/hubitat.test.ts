import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, HostWebSocket, HostWsMessage } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { HubitatDriver, IDLE_MS } from '../src/hubitat.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import devicesAll from './fixtures/hubitat/devices-all.json' with { type: 'json' };
import devices from './fixtures/hubitat/devices.json' with { type: 'json' };

const DEVICES_ALL = JSON.stringify(devicesAll);
const DEVICES = JSON.stringify(devices);
/** As the hub's event socket sends it, spacing included. */
const event = (deviceId: number, name: string, value: string) : string =>
    `{ "source":"DEVICE","name":"${name}","displayName" : "Light", "value" : "${value}", "type" : "null", "unit":"null","deviceId":${deviceId},"hubId":0,"installedAppId":0,"descriptionText" : "Light was turned ${value}"}`;

const CONFIG = { host: '10.0.0.20', appId: 13, token: 'tok' };
const API = 'http://10.0.0.20/apps/api/13';

/** The hub's event socket, driven by the test. */
class FakeSocket implements HostWebSocket {
    readonly protocol = '';
    closed = false;
    #messages = new Set<(message: HostWsMessage) => void>();
    #closes = new Set<(reason?: string) => void>();

    async send() : Promise<void> {}

    async close() : Promise<void> {
        this.drop('closed by the driver');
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

    drop(reason: string) : void {
        if (this.closed) {
            return;
        }

        this.closed = true;
        for (const listener of this.#closes) {
            listener(reason);
        }
    }
}

function setup(answers: Record<string, RecordedResponse> = {}, openSocket?: (url: string) => FakeSocket) {
    const sockets: FakeSocket[] = [];
    const opened: string[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.hubitat,
        config: CONFIG,
        http: { [`${API}/devices/all`]: { body: DEVICES_ALL }, [`${API}/devices?`]: { body: DEVICES }, ...answers },
        ws: (url) => {
            opened.push(url);
            const socket = openSocket?.(url) ?? new FakeSocket();
            sockets.push(socket);

            return socket;
        },
    });
    const driver = new HubitatDriver();
    const office: DataSource = { id: 'office', device: 7 };
    const bath: DataSource = { id: 'bath', device: '8', attribute: 'switch' };

    return { test, driver, office, bath, sockets, opened };
}

async function started(setupResult: ReturnType<typeof setup>) : Promise<void> {
    const { driver, test, office, bath } = setupResult;
    await driver.init(CONFIG, test.host);
    driver.register(office);
    driver.register(bath);
    await driver.refresh([office, bath]);
}

describe('Hubitat driver (legacy HubitatDataService)', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('reads every registered device from devices/all; a source picks an attribute', async () => {
        const run = setup();
        await started(run);

        expect(run.test.requests.map((request) => request.url)).toEqual([`${API}/devices/all?access_token=tok`]);
        expect(run.test.notified).toEqual(['office', 'bath']);
        expect(await run.driver.read(run.office)).toEqual([{ value: { switch: 'off', dataType: 'ENUM', values: ['on', 'off'] } }]);
        expect(await run.driver.read(run.bath)).toEqual([{ value: 'off' }]);
        expect(run.test.failures).toEqual([]);
    });

    it('fails the due sources the hub does not have, or that name no device, and all of them when the hub fails', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);
        const missing = { id: 'missing', device: 99 };
        const nameless = { id: 'nameless' };
        run.driver.register(missing);
        run.driver.register(nameless);
        await run.driver.refresh([missing, nameless]);

        expect(run.test.failures).toEqual([
            { sourceId: 'missing', reason: 'the hub has no device 99, or the Maker API app does not include it' },
            { sourceId: 'nameless', reason: 'the source names no "device"' },
        ]);

        const down = setup({ [`${API}/devices/all`]: { status: 500, body: '' } });
        await started(down);
        expect(down.test.failures.map((failure) => failure.reason)).toEqual(['devices/all answered 500', 'devices/all answered 500']);
    });

    it('applies the event socket\'s events as they come', async () => {
        const run = setup();
        await started(run);
        await vi.advanceTimersByTimeAsync(0);

        expect(run.opened).toEqual(['ws://10.0.0.20/eventsocket']);
        run.sockets[0]!.emit(event(8, 'switch', 'on'));
        expect(run.test.notified).toEqual(['office', 'bath', 'bath']);
        expect(await run.driver.read(run.bath)).toEqual([{ value: 'on' }]);

        // Not for a registered device, not a device event, not JSON: ignored.
        run.sockets[0]!.emit(event(99, 'switch', 'on'));
        run.sockets[0]!.emit('{ "source":"LOCATION","name":"mode","value":"Night","deviceId":0 }');
        run.sockets[0]!.emit('not json');
        expect(run.test.notified).toHaveLength(3);
    });

    it('closes the socket when the hub is not refreshed any more, and opens it again with the next refresh', async () => {
        const run = setup();
        await started(run);
        await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
        expect(run.sockets[0]!.closed).toBe(false);

        await vi.advanceTimersByTimeAsync(10_001);
        expect(run.sockets[0]!.closed).toBe(true);
        expect(run.opened).toHaveLength(1);

        await run.driver.refresh([run.office]);
        await vi.advanceTimersByTimeAsync(0);
        expect(run.opened).toHaveLength(2);
        expect(run.sockets[1]!.closed).toBe(false);
    });

    it('reconnects a lost socket with back-off while the hub is in use', async () => {
        let failOpens = 0;
        const run = setup({}, () => {
            if (failOpens > 0) {
                failOpens--;
                throw new Error('connection refused');
            }

            return new FakeSocket();
        });
        await started(run);
        await vi.advanceTimersByTimeAsync(0);

        failOpens = 2;
        run.sockets[0]!.drop('hub restarted');
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(run.opened).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(run.opened).toHaveLength(4);
        expect(run.sockets.at(-1)!.closed).toBe(false);
        expect(run.test.logs).toEqual([
            'event socket: connection refused; again in 2 s',
            'event socket: connection refused; again in 4 s',
        ]);
    });

    it('sends the commands a device lists, and refuses others', async () => {
        const run = setup({ [`${API}/devices/7/on`]: { body: '' } });
        await started(run);

        expect(await run.driver.command('on', undefined, run.office)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/7/on?access_token=tok`);
        expect(await run.driver.read(run.office)).toMatchObject([{ value: { switch: 'on' } }]);

        const before = run.test.requests.length;
        expect(await run.driver.command('setLevel', 50, run.office)).toBe(false);
        expect(await run.driver.command('on; rm', undefined, run.office)).toBe(false);
        expect(run.test.requests).toHaveLength(before);

        await expect(run.driver.command('on', undefined, { id: 'nameless' })).rejects.toThrow('the source names no "device"');
    });

    it("sends a color as the hub's color map, keeps the light's level, and holds what it set (light-tile.md LT-4)", async () => {
        const bulb = { id: '9', name: 'Bulb', label: 'Lamp', type: 'Generic Zigbee RGBW Light', attributes: { switch: 'off', level: '40', hue: 10, saturation: 50, colorTemperature: 2700, colorMode: 'CT' }, commands: ['on', 'off', 'setLevel', 'setColor', 'setColorTemperature', 'refresh'].map((command) => ({ command })) };
        const map = encodeURIComponent(JSON.stringify({ hue: 67, saturation: 100, level: 40 }));
        const run = setup({
            [`${API}/devices/all`]: { body: JSON.stringify([...devicesAll, bulb]) },
            [`${API}/devices/9/setColor/${map}`]: { body: '' },
            [`${API}/devices/9/setColorTemperature/5000`]: { body: '' },
        });
        await started(run);
        const lamp: DataSource = { id: 'lamp', device: '9' };
        run.driver.register(lamp);
        await run.driver.refresh([lamp]);

        // Blue: hue 240° is 67 of 100.
        expect(await run.driver.command('setColor', '#0000ff', lamp)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/9/setColor/${map}?access_token=tok`);
        expect(await run.driver.read(lamp)).toMatchObject([{ value: { switch: 'on', hue: 67, saturation: 100, colorMode: 'RGB', level: '40' } }]);

        expect(await run.driver.command('setColorTemperature', 5000, lamp)).toBe(true);
        expect(await run.driver.read(lamp)).toMatchObject([{ value: { colorTemperature: 5000, colorMode: 'CT' } }]);
        await expect(run.driver.command('setColor', 'blue', lamp)).rejects.toThrow('#rrggbb');
    });

    it("takes the thermostat tile's set_setpoint as the set-point command the device lists (tiles.md TP-6)", async () => {
        const thermostat = { id: '30', name: 'Thermostat', label: 'Living', type: 'Generic Thermostat', attributes: { temperature: 20, heatingSetpoint: 20 }, commands: ['setHeatingSetpoint', 'refresh'].map((command) => ({ command })) };
        const run = setup({
            [`${API}/devices/all`]: { body: JSON.stringify([...devicesAll, thermostat]) },
            [`${API}/devices/30/setHeatingSetpoint/21.5`]: { body: '' },
        });
        await started(run);
        const living: DataSource = { id: 'living', device: '30' };
        run.driver.register(living);
        await run.driver.refresh([living]);

        expect(await run.driver.command('set_setpoint', 21.5, living)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/30/setHeatingSetpoint/21.5?access_token=tok`);
        // A device without a set-point command refuses it.
        expect(await run.driver.command('set_setpoint', 21.5, run.office)).toBe(false);
    });

    it('reads a thermostat whole as one, its set point and command following the mode (device-roles.md DR-5 to DR-7)', async () => {
        const attributes = { temperature: '24.5', heatingSetpoint: 20, coolingSetpoint: 25, thermostatSetpoint: 20, thermostatMode: 'cool', thermostatOperatingState: 'cooling', supportedThermostatModes: '[heat, cool, auto, off]', humidity: 48 };
        const commands = ['setHeatingSetpoint', 'setCoolingSetpoint', 'setThermostatMode'].map((command) => ({ command }));
        const thermostat = { id: '31', name: 'Thermostat', label: 'Living', type: 'Generic Thermostat', attributes, commands };
        const run = setup({
            [`${API}/devices/all`]: { body: JSON.stringify([...devicesAll, thermostat]) },
            [`${API}/devices/31/setCoolingSetpoint/24`]: { body: '' },
            [`${API}/devices/31/setThermostatMode/heat`]: { body: '' },
            [`${API}/devices/31/setHeatingSetpoint/21`]: { body: '' },
        });
        await started(run);
        const living: DataSource = { id: 'living', device: '31' };
        run.driver.register(living);
        await run.driver.refresh([living]);

        expect((await run.driver.read(living))![0]!.value).toMatchObject({ temperature: 24.5, setpoint: 25, mode: 'cool', state: 'cooling', humidity: 48, unit: '°C' });
        const described = await run.driver.describeSource({ device: '31' });
        expect(described.gives).toEqual({ kind: 'thermostat' });
        expect(described.commands.slice(0, 2)).toEqual([
            { name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: '°C' } },
            { name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: ['Heat', 'Cool', 'Auto', 'Off'].map((label) => ({ value: label.toLowerCase(), label })) } },
        ]);

        expect(described.commands.find((command) => command.name === 'setThermostatMode')?.argument).toEqual(described.commands[1]?.argument);

        // In cool mode the cooling set point; after set_mode heat, the heating one.
        expect(await run.driver.command('set_setpoint', 24, living)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/31/setCoolingSetpoint/24?access_token=tok`);
        expect(await run.driver.command('set_mode', 'heat', living)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/31/setThermostatMode/heat?access_token=tok`);
        expect((await run.driver.read(living))![0]!.value).toMatchObject({ mode: 'heat', setpoint: 20 });
        expect(await run.driver.command('set_setpoint', 21, living)).toBe(true);
        expect(run.test.requests.at(-1)?.url).toBe(`${API}/devices/31/setHeatingSetpoint/21?access_token=tok`);
        expect((await run.driver.read(living))![0]!.value).toMatchObject({ setpoint: 21 });
    });

    it('takes a thermostat in Fahrenheit for one, and off as its state when off', async () => {
        const thermostat = { id: '32', name: 'Thermostat', label: 'Den', type: 'Generic Thermostat', attributes: { temperature: 70, thermostatSetpoint: 68, thermostatMode: 'off', thermostatOperatingState: 'idle' }, commands: [{ command: 'setThermostatSetpoint' }] };
        const run = setup({ [`${API}/devices/all`]: { body: JSON.stringify([...devicesAll, thermostat]) } });
        await started(run);
        const den: DataSource = { id: 'den', device: '32' };
        run.driver.register(den);
        await run.driver.refresh([den]);

        expect((await run.driver.read(den))![0]!.value).toMatchObject({ setpoint: 68, state: 'off', unit: '°F' });
        // No modes listed: no set_mode.
        expect((await run.driver.describeSource({ device: '32' })).commands.map((command) => command.name)).toEqual(['set_setpoint', 'setThermostatSetpoint']);
    });

    it('reports a command the hub refuses', async () => {
        const run = setup({ [`${API}/devices/8/off`]: { status: 404, body: 'Device not found or not authorized to send that command' } });
        await started(run);

        await expect(run.driver.command('off', undefined, run.bath)).rejects.toThrow('off answered 404');
    });

    it('lists the devices the Maker API offers', async () => {
        const run = setup();
        await run.driver.init(CONFIG, run.test.host);

        expect(await run.driver.listDevices()).toEqual([
            { id: '7', name: 'Light | Bureau', kind: 'Virtual Switch', place: 'Office' },
            { id: '8', name: 'Light | Bathroom', kind: 'Virtual Switch', place: 'Badkamer' },
        ]);
    });

    it('may reach only its hub', async () => {
        const run = setup();
        await run.driver.init({ ...CONFIG, host: '10.0.0.66' }, run.test.host);
        run.driver.register(run.office);
        await run.driver.refresh([run.office]);

        expect(run.test.failures).toEqual([{ sourceId: 'office', reason: expect.stringContaining('not permitted: 10.0.0.66') }]);
    });
});

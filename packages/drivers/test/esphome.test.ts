import { describe, expect, it } from 'vitest';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { bytesToBase64, ProtobufMessage, ProtobufWriter } from '@tilez/util';
import { commandsOf, EsphomeDriver, givesOf, packetOf, valueOf } from '../src/esphome.ts';
import type { Packet } from '../src/esphome_frames.ts';
import { decodeEntity, decodeState, MESSAGE, type Entity, type EntityState } from '../src/esphome_messages.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import pico from './fixtures/esphome/pico_temp_sensor.json' with { type: 'json' };
import { FakeEsphomeDevice, type FakeDeviceOptions } from './support/fake_esphome_device.ts';
import { source } from './support/fake_host.ts';

declare const setTimeout: (callback: () => void, ms: number) => unknown;

const bytes = (hex: string) : Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const recorded: Packet[] = pico.packets.map((packet) => ({ type: packet.type, payload: bytes(packet.payload) }));
const PICO: FakeDeviceOptions = {
    entities: recorded.filter((packet) => packet.type !== MESSAGE.listEntitiesDone && packet.type !== 25),
    states: recorded.filter((packet) => packet.type === 25),
    name: 'temp-sensor-123456',
    friendlyName: 'Temp Sensor 123456',
};
const KEY = new Uint8Array(32).fill(3);
const CONFIG = { host: '10.0.0.5' };

const wait = (ms: number) : Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const entityOf = (writer: ProtobufWriter, type: number) : Entity => decodeEntity(type, writer.finish())!;
const stateOf = (writer: ProtobufWriter, type: number) : EntityState => decodeState(type, writer.finish())!;

async function started(device: FakeEsphomeDevice, config: Record<string, unknown> = CONFIG) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.esphome, config, tcp: () => device.connect() });
    const driver = new EsphomeDriver();
    await driver.init(config, test.host);

    return { driver, test };
}

describe('ESPHome values (EH-3)', () => {
    it('gives a sensor\'s number to its accuracy, and nothing for a missing or NaN state', () => {
        const temperature = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Temperature').string(6, '°C').int32(7, 1), 16);
        const uptime = entityOf(new ProtobufWriter().fixed32(2, 2).string(3, 'Uptime').string(6, 's'), 16);

        expect(valueOf(temperature, stateOf(new ProtobufWriter().fixed32(1, 1).float(2, 24.6), 25))).toBe(24.6);
        expect(valueOf(uptime, stateOf(new ProtobufWriter().fixed32(1, 2).float(2, 1263.015), 25))).toBe(1263);
        expect(valueOf(temperature, stateOf(new ProtobufWriter().fixed32(1, 1).bool(3, true), 25))).toBeUndefined();
        expect(valueOf(temperature, stateOf(new ProtobufWriter().fixed32(1, 1).float(2, Number.NaN), 25))).toBeUndefined();
        expect(valueOf(temperature, undefined)).toBeUndefined();
        expect(givesOf(temperature)).toEqual({ kind: 'number', unit: '°C', decimals: 1 });
        expect(givesOf(uptime)).toEqual({ kind: 'number', unit: 's', decimals: 0 });
    });

    it('gives a switch, a binary sensor and a fan as on or off', () => {
        const relay = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Relay'), 17);
        const door = entityOf(new ProtobufWriter().fixed32(2, 2).string(3, 'Door'), 12);
        const fan = entityOf(new ProtobufWriter().fixed32(2, 3).string(3, 'Fan'), 14);

        expect(valueOf(relay, stateOf(new ProtobufWriter().fixed32(1, 1).bool(2, true), 26))).toBe('on');
        expect(valueOf(door, stateOf(new ProtobufWriter().fixed32(1, 2), 21))).toBe('off');
        expect(valueOf(fan, stateOf(new ProtobufWriter().fixed32(1, 3).bool(2, true), 23))).toBe('on');
        expect([givesOf(relay), givesOf(door), givesOf(fan)]).toEqual([{ kind: 'onOff' }, { kind: 'onOff' }, { kind: 'onOff' }]);
    });

    it('gives a light as the light tile\'s record (LT-1)', () => {
        // Color temperature (11) and RGB (35); 153 to 500 mireds.
        const lamp = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Lamp').uints(12, [11, 35]).float(9, 153).float(10, 500), 15);
        const inColor = stateOf(new ProtobufWriter().fixed32(1, 1).bool(2, true).float(3, 0.5).uint(11, 35).float(4, 1).float(5, 0.5).float(6, 0).float(8, 250), 24);
        const inWhite = stateOf(new ProtobufWriter().fixed32(1, 1).bool(2, true).float(3, 1).uint(11, 11).float(4, 1).float(5, 1).float(6, 1).float(8, 370), 24);

        expect(valueOf(lamp, inColor)).toEqual({ switch: 'on', level: 50, colorTemperature: 4000, color: '#ff8000', colorMode: 'RGB' });
        expect(valueOf(lamp, inWhite)).toMatchObject({ level: 100, colorTemperature: 2703, colorMode: 'CT' });
        expect(givesOf(lamp)).toEqual({ kind: 'light' });

        const plain = entityOf(new ProtobufWriter().fixed32(2, 2).string(3, 'Plug lamp').uints(12, [1]), 15);
        expect(valueOf(plain, stateOf(new ProtobufWriter().fixed32(1, 2), 24))).toEqual({ switch: 'off' });
    });

    it('gives a climate as a thermostat (DR-5), with an air conditioner\'s fan, swing and preset', () => {
        const airConditioner = entityOf(
            new ProtobufWriter().fixed32(2, 1).string(3, 'Air Conditioner').bool(5, true).uints(7, [0, 1, 2, 3, 4, 5]).uints(13, [2, 3]).strings(15, ['silent']).uints(14, [0, 1]).uints(16, [0, 5]),
            46,
        );
        const cooling = stateOf(new ProtobufWriter().fixed32(1, 1).uint(2, 2).float(3, 26.5).float(4, 22).uint(9, 2).string(11, 'silent').uint(10, 1).uint(12, 5), 47);
        const off = stateOf(new ProtobufWriter().fixed32(1, 1).float(3, Number.NaN).float(4, Number.NaN), 47);

        expect(valueOf(airConditioner, cooling)).toEqual({ temperature: 26.5, setpoint: 22, mode: 'cool', unit: '°C', fanMode: 'silent', swingMode: 'both', preset: 'eco' });
        expect(valueOf(airConditioner, off)).toMatchObject({ temperature: null, setpoint: null, mode: 'off' });
        expect(givesOf(airConditioner)).toEqual({ kind: 'thermostat' });
    });

    it('gives a two-point climate the set point its mode uses (DR-7), and what it is doing', () => {
        const heatPump = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Heat pump').bool(5, true).bool(6, true).bool(12, true).bool(22, true).uint(28, 1), 46);
        const heating = stateOf(new ProtobufWriter().fixed32(1, 1).uint(2, 3).float(3, 66).float(5, 68).float(6, 75).uint(8, 3).float(14, 40), 47);

        expect(valueOf(heatPump, heating)).toEqual({ temperature: 66, setpoint: 68, mode: 'heat', unit: '°F', state: 'heating', action: 'heating', humidity: 40 });
    });

    it('gives a cover\'s position and whether it is open', () => {
        const blind = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Blind').bool(6, true), 13);

        expect(valueOf(blind, stateOf(new ProtobufWriter().fixed32(1, 1).float(3, 0.4), 22))).toEqual({ position: 40, state: 'open' });
        expect(valueOf(blind, stateOf(new ProtobufWriter().fixed32(1, 1).uint(5, 2), 22))).toEqual({ position: 0, state: 'closing' });
        expect(valueOf(blind, stateOf(new ProtobufWriter().fixed32(1, 1), 22))).toEqual({ position: 0, state: 'closed' });
    });

    it('gives a number, a select and a text sensor as they are', () => {
        const number = entityOf(new ProtobufWriter().fixed32(2, 1).string(3, 'Target').string(11, 'min'), 49);
        const select = entityOf(new ProtobufWriter().fixed32(2, 2).string(3, 'Mode').strings(6, ['Eco', 'Boost']), 52);
        const version = entityOf(new ProtobufWriter().fixed32(2, 3).string(3, 'Version'), 18);

        expect(valueOf(number, stateOf(new ProtobufWriter().fixed32(1, 1).float(2, 0.1), 50))).toBe(0.1);
        expect(valueOf(select, stateOf(new ProtobufWriter().fixed32(1, 2).string(2, 'Eco'), 53))).toBe('Eco');
        expect(valueOf(version, stateOf(new ProtobufWriter().fixed32(1, 3).string(2, '2026.10.2'), 27))).toBe('2026.10.2');
        expect(givesOf(number)).toEqual({ kind: 'number', unit: 'min' });
    });
});

describe('EsphomeDriver', () => {
    it('reads its sources from one connection (EH-3, EH-8)', async () => {
        const device = new FakeEsphomeDevice(PICO);
        const { driver, test } = await started(device);
        const temperature = source('t', { entity: 'sensor/Temperature' });
        const humidity = source('h', { entity: 'sensor/Humidity' });
        const restart = source('r', { entity: 'button/Restart' });
        const missing = source('m', { entity: 'sensor/Pressure' });
        for (const each of [temperature, humidity, restart, missing]) {
            driver.register(each);
        }

        await driver.refresh([temperature, humidity, restart, missing]);

        expect(await driver.read(temperature)).toEqual([{ value: 24.6 }]);
        expect(await driver.read(humidity)).toEqual([{ value: 41 }]);
        expect(test.notified).toContain('t');
        expect(test.failures).toEqual([
            { sourceId: 'r', reason: 'Restart is a setup button, pressed only after a confirmation, which Tilez cannot ask for yet' },
            { sourceId: 'm', reason: 'the device has no sensor/Pressure' },
        ]);

        await driver.refresh([temperature]);

        expect(device.connections).toHaveLength(1);
        await driver.dispose();
    });

    it('applies a change as soon as the device sends it (EH-5)', async () => {
        const device = new FakeEsphomeDevice(PICO);
        const { driver, test } = await started(device);
        const temperature = source('t', { entity: 'sensor/Temperature' });
        driver.register(temperature);
        await driver.refresh([temperature]);
        const before = test.notified.length;

        // 25.6 °C for the Temperature entity (key 0x35a123f9).
        device.sendState({ type: 25, payload: bytes('0df923a13515cdcccc41') });
        await wait(10);

        expect(test.notified.length).toBe(before + 1);
        expect(await driver.read(temperature)).toEqual([{ value: 25.6 }]);
        await driver.dispose();
    });

    it('fails its sources with why, while the device is gone, and comes back (EH-5)', async () => {
        const device = new FakeEsphomeDevice(PICO);
        const { driver, test } = await started(device);
        const temperature = source('t', { entity: 'sensor/Temperature' });
        driver.register(temperature);
        await driver.refresh([temperature]);

        device.connections[0]!.close();
        await wait(20);
        await driver.refresh([temperature]);

        expect(test.failures.at(-1)).toEqual({ sourceId: 't', reason: 'the device closed the connection' });

        // The first retry is a second later.
        await wait(1_300);
        await driver.refresh([temperature]);

        expect(device.connections).toHaveLength(2);
        expect(test.failures).toHaveLength(1);
        await driver.dispose();
    });

    it('says the device cannot be reached', async () => {
        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.esphome, config: CONFIG, tcp: () => Promise.reject(new Error('EHOSTUNREACH')) });
        const driver = new EsphomeDriver();
        await driver.init(CONFIG, test.host);
        const temperature = source('t', { entity: 'sensor/Temperature' });

        await driver.refresh([temperature]);

        expect(test.failures).toEqual([{ sourceId: 't', reason: 'could not reach the device at 10.0.0.5:6053: EHOSTUNREACH' }]);
        await driver.dispose();
    });

    it('offers the entities in the device\'s order, with their values and categories (EH-6)', async () => {
        const { driver } = await started(new FakeEsphomeDevice(PICO));

        expect(await driver.choices('entity')).toEqual([
            { value: 'sensor/Temperature', label: 'Temperature', detail: 'Sensor · 24.6 °C', gives: { kind: 'number', unit: '°C', decimals: 1 } },
            { value: 'sensor/Humidity', label: 'Humidity', detail: 'Sensor · 41 %', gives: { kind: 'number', unit: '%', decimals: 0 } },
            { value: 'sensor/Dew Point', label: 'Dew Point', detail: 'Sensor · 10.6 °C', gives: { kind: 'number', unit: '°C', decimals: 1 } },
            { value: 'sensor/WiFi Signal', label: 'WiFi Signal', detail: 'Sensor · -66 dBm · diagnostic', gives: { kind: 'number', unit: 'dBm', decimals: 0 }, isDiagnostic: true },
            { value: 'sensor/Uptime', label: 'Uptime', detail: 'Sensor · 1323 s · diagnostic', gives: { kind: 'number', unit: 's', decimals: 0 }, isDiagnostic: true },
        ]);
        expect(await driver.describeSource({ entity: 'sensor/Humidity' })).toEqual({ gives: { kind: 'number', unit: '%', decimals: 0 }, label: 'Humidity', commands: [] });
        await driver.dispose();
    });

    describe('its test (EH-1)', () => {
        it('reads the device\'s information and entities, and learns its MAC', async () => {
            const { driver } = await started(new FakeEsphomeDevice({ ...PICO, key: KEY }), { ...CONFIG, key: bytesToBase64(KEY) });

            expect(await driver.test()).toEqual({ ok: true, detail: 'Temp Sensor 123456 (rpipicow), ESPHome 2026.10.2: 6 entities.', config: { mac: 'aabbccddeeff' } });
        });

        it('takes the device it was made for, and no other', async () => {
            const same = await started(new FakeEsphomeDevice(PICO), { ...CONFIG, mac: 'AA:BB:CC:DD:EE:FF' });
            const other = await started(new FakeEsphomeDevice(PICO), { ...CONFIG, mac: '28cdc1123456' });

            expect(await same.driver.test()).toMatchObject({ ok: true });
            expect(await other.driver.test()).toEqual({ ok: false, reason: 'This is not the device this connection was made for (28cdc1123456), but Temp Sensor 123456 (aabbccddeeff).' });
        });

        it('asks for the key again when the device needs one or refuses it', async () => {
            const needs = await started(new FakeEsphomeDevice({ ...PICO, key: KEY }));
            const refused = await started(new FakeEsphomeDevice({ ...PICO, key: KEY }), { ...CONFIG, key: bytesToBase64(new Uint8Array(32)) });

            expect(await needs.driver.test()).toMatchObject({ ok: false, needsPairing: true, reason: expect.stringMatching(/uses encryption/) });
            expect(await refused.driver.test()).toMatchObject({ ok: false, needsPairing: true, reason: expect.stringMatching(/refused the encryption key/) });
        });

        it('closes its connection after', async () => {
            const device = new FakeEsphomeDevice(PICO);
            const { driver } = await started(device);
            await driver.test();
            await wait(10);

            expect(device.openConnections).toBe(0);
        });
    });

    it('reaches only the device its connection names', async () => {
        expect(BUILT_IN_MANIFESTS.esphome.permissions).toEqual({ hosts: [], configHosts: ['host'], ws: false, tcp: true });
        expect(BUILT_IN_MANIFESTS.esphome.discovery).toEqual({ mdns: '_esphomelib._tcp', configField: 'host' });

        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.esphome, config: CONFIG, tcp: () => new FakeEsphomeDevice().connect() });

        await expect(test.host.tcp('10.0.0.6', 6053)).rejects.toThrow();
    });
});

describe('ESPHome commands (EH-4)', () => {
    const relay = entityOf(new ProtobufWriter().fixed32(2, 11).string(3, 'Relay'), 17);
    const lamp = entityOf(new ProtobufWriter().fixed32(2, 12).string(3, 'Lamp').uints(12, [11, 35]).float(9, 153).float(10, 500), 15);
    const airConditioner = entityOf(
        new ProtobufWriter().fixed32(2, 13).string(3, 'Air Conditioner').bool(5, true).uints(7, [0, 1, 2, 3]).float(8, 17).float(9, 30).float(10, 0.5).uints(13, [2, 3]).strings(15, ['silent']).uints(14, [0, 1]).uints(16, [0, 5]).strings(17, ['freeze protection']),
        46,
    );
    const heatPump = entityOf(new ProtobufWriter().fixed32(2, 14).string(3, 'Heat pump').bool(6, true).uints(7, [0, 1, 2, 3]).float(8, 10).float(9, 30), 46);
    const blind = entityOf(new ProtobufWriter().fixed32(2, 15).string(3, 'Blind').bool(6, true).bool(12, true), 13);
    const target = entityOf(new ProtobufWriter().fixed32(2, 16).string(3, 'Target').float(6, 5).float(7, 25).float(8, 0.5).string(11, '°C'), 49);
    const preset = entityOf(new ProtobufWriter().fixed32(2, 17).string(3, 'Preset').strings(6, ['Eco', 'Boost']), 52);
    const doorbell = entityOf(new ProtobufWriter().fixed32(2, 18).string(3, 'Ring'), 61);
    const restart = entityOf(new ProtobufWriter().fixed32(2, 19).string(3, 'Restart').uint(7, 1), 61);

    /** The command's fields, decoded. */
    const sent = (entity: Entity, name: string, arg?: unknown, state?: EntityState) : { type: number; fields: ProtobufMessage } => {
        const packet = packetOf(entity, name, arg, state)!;

        return { type: packet.type, fields: new ProtobufMessage(packet.payload) };
    };

    it('offers each entity\'s commands, with their arguments', () => {
        expect(commandsOf(relay)).toEqual([{ name: 'on' }, { name: 'off' }]);
        expect(commandsOf(lamp)).toEqual([
            { name: 'on' },
            { name: 'off' },
            { name: 'setLevel', argument: { kind: 'number', unit: '%', min: 0, max: 100 } },
            { name: 'setColorTemperature', argument: { kind: 'number', unit: 'K', min: 2000, max: 6536 } },
            { name: 'setColor', argument: { kind: 'text' } },
        ]);
        expect(commandsOf(airConditioner)).toEqual([
            { name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: '°C', min: 17, max: 30, step: 0.5 } },
            { name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'heat_cool', label: 'Heat cool' }, { value: 'cool', label: 'Cool' }, { value: 'heat', label: 'Heat' }] } },
            { name: 'set_fan_mode', label: 'Set the fan mode', argument: { kind: 'text', values: [{ value: 'auto', label: 'Auto' }, { value: 'low', label: 'Low' }, { value: 'silent', label: 'Silent' }] } },
            { name: 'set_swing_mode', label: 'Set the swing', argument: { kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'both', label: 'Both' }] } },
            { name: 'set_preset', label: 'Set the preset', argument: { kind: 'text', values: [{ value: 'none', label: 'None' }, { value: 'eco', label: 'Eco' }, { value: 'freeze protection', label: 'Freeze protection' }] } },
        ]);
        expect(commandsOf(blind).map((command) => command.name)).toEqual(['open', 'close', 'stop', 'setPosition']);
        expect(commandsOf(target)).toEqual([{ name: 'set', argument: { kind: 'number', unit: '°C', min: 5, max: 25, step: 0.5 } }]);
        expect(commandsOf(preset)).toEqual([{ name: 'set', argument: { kind: 'text', values: [{ value: 'Eco' }, { value: 'Boost' }] } }]);
        expect(commandsOf(doorbell)).toEqual([{ name: 'press' }]);
        // A setup button waits for a confirmation the tiles cannot ask for yet (EH-10).
        expect(commandsOf(restart)).toEqual([]);
        expect(packetOf(restart, 'press', undefined)).toBeUndefined();
    });

    it('switches a switch', () => {
        const on = sent(relay, 'on');
        const off = sent(relay, 'off');

        expect([on.type, on.fields.fixed32(1), on.fields.bool(2)]).toEqual([33, 11, true]);
        expect(off.fields.bool(2)).toBe(false);
        expect(packetOf(relay, 'setLevel', 50)).toBeUndefined();
    });

    it('dims a light, sets its white and its color, each with its color mode', () => {
        const level = sent(lamp, 'setLevel', 50).fields;
        expect([level.bool(2), level.bool(3), level.bool(4), level.float(5)]).toEqual([true, true, true, 0.5]);

        const off = sent(lamp, 'setLevel', 0).fields;
        expect([off.bool(2), off.bool(3), off.has(4)]).toEqual([true, false, false]);

        const white = sent(lamp, 'setColorTemperature', 4000).fields;
        expect([white.bool(12), white.float(13), white.bool(22), white.uint32(23)]).toEqual([true, 250, true, 11]);

        // Warmer than the lamp goes: its warmest.
        expect(sent(lamp, 'setColorTemperature', 1000).fields.float(13)).toBe(500);

        const color = sent(lamp, 'setColor', '#ff8000').fields;
        expect([color.bool(6), color.float(7), color.float(9), color.uint32(23)]).toEqual([true, 1, 0, 35]);
        expect(color.float(8)).toBeCloseTo(0.502, 3);
        expect(() => packetOf(lamp, 'setColor', 'orange')).toThrow('setColor takes a color as #rrggbb');
    });

    it('sets a climate\'s set point within its range, its mode, and an air conditioner\'s fan, swing and preset', () => {
        const setpoint = sent(airConditioner, 'set_setpoint', 35);
        expect([setpoint.type, setpoint.fields.bool(4), setpoint.fields.float(5)]).toEqual([48, true, 30]);
        expect(sent(airConditioner, 'set_setpoint', '21.5').fields.float(5)).toBe(21.5);

        const mode = sent(airConditioner, 'set_mode', 'cool').fields;
        expect([mode.bool(2), mode.uint32(3)]).toEqual([true, 2]);
        // Off is 0: the flag says it is meant.
        const off = sent(airConditioner, 'set_mode', 'off').fields;
        expect([off.bool(2), off.uint32(3)]).toEqual([true, 0]);

        const fan = sent(airConditioner, 'set_fan_mode', 'low').fields;
        expect([fan.bool(12), fan.uint32(13)]).toEqual([true, 3]);
        const silent = sent(airConditioner, 'set_fan_mode', 'silent').fields;
        expect([silent.has(12), silent.bool(16), silent.string(17)]).toEqual([false, true, 'silent']);

        expect(sent(airConditioner, 'set_swing_mode', 'both').fields.uint32(15)).toBe(1);
        expect(sent(airConditioner, 'set_preset', 'eco').fields.uint32(19)).toBe(5);
        expect(sent(airConditioner, 'set_preset', 'freeze protection').fields.string(21)).toBe('freeze protection');

        expect(() => packetOf(airConditioner, 'set_mode', 'auto')).toThrow('set_mode takes one of off, heat_cool, cool, heat');
        expect(() => packetOf(airConditioner, 'set_setpoint', 'warm')).toThrow('set_setpoint takes a number');
    });

    it('sets the set point a two-point climate\'s mode uses (DR-7)', () => {
        const stateIn = (mode: number) : EntityState => stateOf(new ProtobufWriter().fixed32(1, 14).uint(2, mode), 47);

        expect(sent(heatPump, 'set_setpoint', 20, stateIn(3)).fields.float(7)).toBe(20);
        expect(sent(heatPump, 'set_setpoint', 24, stateIn(2)).fields.float(9)).toBe(24);
        expect(() => packetOf(heatPump, 'set_setpoint', 22, stateIn(1))).toThrow('Heat pump has two set points in this mode: set it to heat or cool first');
    });

    it('opens, closes, stops and positions a cover', () => {
        expect(sent(blind, 'open').fields.float(5)).toBe(1);

        const close = sent(blind, 'close').fields;
        expect([close.bool(4), close.float(5)]).toEqual([true, 0]);

        const stop = sent(blind, 'stop').fields;
        expect([stop.bool(8), stop.has(4)]).toEqual([true, false]);
        expect(sent(blind, 'setPosition', 40).fields.float(5)).toBeCloseTo(0.4, 5);
    });

    it('sets a number within its range and a select to one of its options, and presses a button', () => {
        expect(sent(target, 'set', 30).fields.float(2)).toBe(25);
        expect(sent(preset, 'set', 'Boost').fields.string(2)).toBe('Boost');
        expect(() => packetOf(preset, 'set', 'Turbo')).toThrow('set takes one of Eco, Boost');
        expect(sent(doorbell, 'press')).toMatchObject({ type: 62 });
    });

    it('sends a command to the device, and refuses a setup button', async () => {
        const device = new FakeEsphomeDevice({
            ...PICO,
            entities: [...PICO.entities!, { type: 17, payload: new ProtobufWriter().fixed32(2, 11).string(3, 'Relay').finish() }],
            states: [...PICO.states!, { type: 26, payload: new ProtobufWriter().fixed32(1, 11).finish() }],
        });
        const { driver } = await started(device);
        const relaySource = source('relay', { entity: 'switch/Relay' });
        const restartSource = source('restart', { entity: 'button/Restart' });

        expect(await driver.describeSource({ entity: 'switch/Relay' })).toEqual({ gives: { kind: 'onOff' }, label: 'Relay', commands: [{ name: 'on' }, { name: 'off' }] });
        expect(await driver.command('on', undefined, relaySource)).toBe(true);
        expect(await driver.command('setLevel', 50, relaySource)).toBe(false);
        await expect(driver.command('press', undefined, restartSource)).rejects.toThrow('Restart is a setup button');
        await wait(10);

        const commands = device.received.filter((packet) => packet.type === 33);
        expect(commands).toHaveLength(1);
        expect(new ProtobufMessage(commands[0]!.payload).bool(2)).toBe(true);
        expect(device.received.some((packet) => packet.type === 62)).toBe(false);
        await driver.dispose();
    });
});

describe('the editor\'s lines for lights, climates, covers and buttons (EH-6)', () => {
    it('say what matters of a record, not its JSON', async () => {
        const device = new FakeEsphomeDevice({
            entities: [
                { type: 15, payload: new ProtobufWriter().fixed32(2, 1).string(3, 'Lamp').uints(12, [3]).finish() },
                { type: 46, payload: new ProtobufWriter().fixed32(2, 2).string(3, 'Air Conditioner').bool(5, true).uints(7, [0, 2]).finish() },
                { type: 13, payload: new ProtobufWriter().fixed32(2, 3).string(3, 'Blind').bool(6, true).finish() },
                { type: 61, payload: new ProtobufWriter().fixed32(2, 4).string(3, 'Doorbell').finish() },
            ],
            states: [
                { type: 24, payload: new ProtobufWriter().fixed32(1, 1).bool(2, true).float(3, 0.6).finish() },
                { type: 47, payload: new ProtobufWriter().fixed32(1, 2).uint(2, 2).float(3, 26.5).float(4, 22).finish() },
                { type: 22, payload: new ProtobufWriter().fixed32(1, 3).float(3, 0.4).finish() },
            ],
        });
        const { driver } = await started(device);

        expect((await driver.choices('entity')).map((choice) => [choice.value, choice.detail])).toEqual([
            ['light/Lamp', 'Light · on, 60 %'],
            ['climate/Air Conditioner', 'Climate · cool, 26.5 °C, set to 22 °C'],
            ['cover/Blind', 'Cover · open, 40 %'],
            ['button/Doorbell', 'Button'],
        ]);
        await driver.dispose();
    });
});

describe('a device without a key yet (QE-6)', () => {
    const NEW_KEY = bytesToBase64(new Uint8Array(32).map((_, index) => 200 - index));

    it('is read without one, and says it takes one', async () => {
        const { driver } = await started(new FakeEsphomeDevice({ ...PICO, provisionable: true }));

        expect(await driver.test()).toEqual({ ok: true, detail: 'Temp Sensor 123456 (rpipicow), ESPHome 2026.10.2: 6 entities.', config: { mac: 'aabbccddeeff' }, canSetKey: true });
    });

    it('takes the key the test gives it, over the setup key, and then answers only with it', async () => {
        const device = new FakeEsphomeDevice({ ...PICO, provisionable: true });
        const { driver } = await started(device, { ...CONFIG, setKey: NEW_KEY });

        expect(await driver.test()).toEqual({ ok: true, detail: 'Temp Sensor 123456 (rpipicow), ESPHome 2026.10.2: 6 entities.', config: { mac: 'aabbccddeeff', key: NEW_KEY } });
        expect(device.key && bytesToBase64(device.key)).toBe(NEW_KEY);
        expect(device.isProvisionable).toBe(false);

        const without = await started(device);
        const withKey = await started(device, { ...CONFIG, key: NEW_KEY });

        expect(await without.driver.test()).toMatchObject({ ok: false, needsPairing: true });
        expect(await withKey.driver.test()).toEqual({ ok: true, detail: expect.stringMatching(/6 entities/), config: { mac: 'aabbccddeeff' } });
    });

    it('is not given a key when it has one, or has no encryption', async () => {
        const keyed = await started(new FakeEsphomeDevice({ ...PICO, key: KEY }), { ...CONFIG, setKey: NEW_KEY });
        const plain = await started(new FakeEsphomeDevice(PICO), { ...CONFIG, setKey: NEW_KEY });

        expect(await keyed.driver.test()).toEqual({ ok: false, reason: 'The device has a key already: it can only be changed in its YAML (api: encryption: key:), or by someone who has it.' });
        expect(await plain.driver.test()).toMatchObject({ ok: false, reason: expect.stringMatching(/does not support encryption/) });
    });

    it('refuses a key that is not one, before connecting', async () => {
        const device = new FakeEsphomeDevice({ ...PICO, provisionable: true });
        const { driver } = await started(device, { ...CONFIG, setKey: bytesToBase64(new Uint8Array(16)) });

        expect(await driver.test()).toMatchObject({ ok: false, reason: expect.stringMatching(/not 32/) });
        expect(device.connections).toHaveLength(0);
    });
});

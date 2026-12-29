import { describe, expect, it } from 'vitest';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { bytesToBase64, ProtobufMessage } from '@tilez/util';
import { EsphomeConnection, keyBytesOf, LOST_AFTER_MS, PING_AFTER_MS } from '../src/esphome_connection.ts';
import { FrameError, NoiseCodec, PlainCodec, type Packet } from '../src/esphome_frames.ts';
import { MESSAGE, type EntityState } from '../src/esphome_messages.ts';
import { FakeEsphomeDevice } from './support/fake_esphome_device.ts';
import pico from './fixtures/esphome/pico_temp_sensor.json' with { type: 'json' };

declare const setTimeout: (callback: () => void, ms: number) => unknown;

const bytes = (hex: string) : Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const recorded: Packet[] = pico.packets.map((packet) => ({ type: packet.type, payload: bytes(packet.payload) }));
const PICO = { entities: recorded.filter((packet) => packet.type !== MESSAGE.listEntitiesDone && packet.type !== 25), states: recorded.filter((packet) => packet.type === 25) };

const KEY = new Uint8Array(32).map((_, index) => index * 7);
const KEY_TEXT = bytesToBase64(KEY);

const hostFor = (device: FakeEsphomeDevice) => createTestHost({ tcp: () => device.connect() });

const settle = () : Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** The error of opening and asking for the device's information: a refusal may come just after the hello. */
async function openFails(device: FakeEsphomeDevice, key?: string) : Promise<Error> {
    try {
        const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5', ...(key === undefined ? {} : { key }) });
        await connection.deviceInfo();
    } catch (error) {
        return error as Error;
    }

    throw new Error('the device answered');
}

describe('EsphomeConnection', () => {
    for (const encrypted of [false, true]) {
        const label = encrypted ? 'with a key' : 'without encryption';

        it(`reads a device ${label}: hello, its information, its entities and its states`, async () => {
            const device = new FakeEsphomeDevice({ ...PICO, ...(encrypted ? { key: KEY } : {}), name: 'temp-sensor', friendlyName: 'Temp Sensor' });
            const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5', ...(encrypted ? { key: KEY_TEXT } : {}) });

            expect(connection.hello).toEqual({ apiVersion: { major: 1, minor: 19 }, serverInfo: '2026.10.2', name: 'temp-sensor' });
            expect((await connection.deviceInfo()).friendlyName).toBe('Temp Sensor');
            expect((await connection.listEntities()).map((entity) => entity.name)).toEqual(['Temperature', 'Humidity', 'Dew Point', 'WiFi Signal', 'Uptime', 'Restart']);

            const states: EntityState[] = [];
            await connection.subscribeStates((state) => states.push(state));
            await settle();

            expect(states).toHaveLength(5);

            await connection.close();
            await settle();

            expect(device.received.map((packet) => packet.type)).toEqual([
                MESSAGE.helloRequest, MESSAGE.authenticationRequest, MESSAGE.deviceInfoRequest, MESSAGE.listEntitiesRequest, MESSAGE.subscribeStatesRequest, MESSAGE.disconnectRequest,
            ]);
            expect(device.openConnections).toBe(0);
        });
    }

    it('hands on a state the device sends later', async () => {
        const device = new FakeEsphomeDevice(PICO);
        const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5' });
        const states: EntityState[] = [];
        await connection.subscribeStates((state) => states.push(state));
        await settle();

        device.sendState({ type: 25, payload: bytes('0df923a13515cdcccc41') });
        await settle();

        expect(states.at(-1)?.value).toBeCloseTo(25.6, 4);
    });

    it('answers the device\'s ping and its question for the time', async () => {
        const device = new FakeEsphomeDevice();
        const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5' });
        const link = device.connections[0]!;

        link.sendPacket({ type: MESSAGE.pingRequest, payload: new Uint8Array(0) });
        link.sendPacket({ type: MESSAGE.getTimeRequest, payload: new Uint8Array(0) });
        await settle();

        const types = device.received.map((packet) => packet.type);
        expect(types).toContain(MESSAGE.pingResponse);
        const time = device.received.find((packet) => packet.type === MESSAGE.getTimeResponse);
        expect(Math.abs(new ProtobufMessage(time!.payload).fixed32(1) - Date.now() / 1000)).toBeLessThan(5);

        await connection.close();
    });

    it('pings a silent device once, and gives it up when it stays silent', async () => {
        const device = new FakeEsphomeDevice({ silentTo: [MESSAGE.pingRequest] });
        const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5' });
        const closed: (string | undefined)[] = [];
        connection.onClose((reason) => closed.push(reason));
        const start = Date.now();

        await connection.keepAlive(start + PING_AFTER_MS - 1);
        await connection.keepAlive(start + PING_AFTER_MS + 1);
        await connection.keepAlive(start + PING_AFTER_MS + 2);
        await settle();

        expect(device.received.filter((packet) => packet.type === MESSAGE.pingRequest)).toHaveLength(1);
        expect(connection.isClosed).toBe(false);

        await connection.keepAlive(start + LOST_AFTER_MS + 1);

        expect(connection.isClosed).toBe(true);
        expect(closed).toEqual(['the device stopped answering']);
    });

    it('closes when the device says it does, and tells why', async () => {
        const device = new FakeEsphomeDevice();
        const connection = await EsphomeConnection.open(hostFor(device).host, { address: '10.0.0.5' });
        const closed: (string | undefined)[] = [];
        connection.onClose((reason) => closed.push(reason));

        device.connections[0]!.sendPacket({ type: MESSAGE.disconnectRequest, payload: Uint8Array.of(0x08, 1) });
        await settle();

        expect(device.received.map((packet) => packet.type)).toContain(MESSAGE.disconnectResponse);
        expect(closed).toEqual(['the device closed its window for setting a key']);
        await expect(connection.deviceInfo()).rejects.toThrow(/closed its window/);
    });

    describe('when it cannot start (EH-1)', () => {
        it('says a device with encryption needs its key', async () => {
            const error = await openFails(new FakeEsphomeDevice({ key: KEY }));

            expect(error).toBeInstanceOf(FrameError);
            expect((error as FrameError).reason).toBe('needs-key');
        });

        it('says a device refused the key', async () => {
            const error = await openFails(new FakeEsphomeDevice({ key: KEY }), bytesToBase64(new Uint8Array(32).fill(9)));

            expect((error as FrameError).reason).toBe('key-refused');
            expect(error.message).toMatch(/refused the encryption key/);
        });

        it('says a device without encryption takes no key', async () => {
            const error = await openFails(new FakeEsphomeDevice(), KEY_TEXT);

            expect((error as FrameError).reason).toBe('no-encryption');
        });

        it('says a password is not supported', async () => {
            const error = await openFails(new FakeEsphomeDevice({ password: true }));

            expect(error.message).toMatch(/password, which Tilez does not support/);
        });

        it('says what is wrong with a key that is not one', async () => {
            expect((await openFails(new FakeEsphomeDevice({ key: KEY }), 'not base64!')).message).toMatch(/not base64/);
            expect((await openFails(new FakeEsphomeDevice({ key: KEY }), bytesToBase64(new Uint8Array(16)))).message).toMatch(/16 bytes, not 32/);
        });

        it('says a device that does not answer did not answer', async () => {
            const device = new FakeEsphomeDevice({ silentTo: [MESSAGE.helloRequest] });
            const test = createTestHost({ tcp: () => device.connect(), instantSleep: true });

            await expect(EsphomeConnection.open(test.host, { address: '10.0.0.5' })).rejects.toThrow(/did not say hello/);
            await settle();
            expect(device.openConnections).toBe(0);
        });

        it('says a device it cannot reach could not be reached', async () => {
            const test = createTestHost({ tcp: () => Promise.reject(new Error('ECONNREFUSED')) });

            await expect(EsphomeConnection.open(test.host, { address: '10.0.0.5' })).rejects.toThrow('could not reach the device at 10.0.0.5:6053: ECONNREFUSED');
        });
    });
});

describe('the frames', () => {
    it('put plain packets together from pieces of any size', () => {
        const sender = new PlainCodec();
        const receiver = new PlainCodec();
        const wire = Uint8Array.from([...sender.encode({ type: 25, payload: Uint8Array.of(1, 2, 3) }), ...sender.encode({ type: 300, payload: new Uint8Array(200) })]);
        const packets: Packet[] = [];

        for (const byte of wire) {
            packets.push(...receiver.receive(Uint8Array.of(byte)));
        }

        expect(packets.map((packet) => [packet.type, packet.payload.length])).toEqual([[25, 3], [300, 200]]);
    });

    it('refuse a stream that is not ESPHome\'s', () => {
        expect(() => new PlainCodec().receive(Uint8Array.of(0x48, 0x54, 0x54))).toThrow(FrameError);
        expect(() => new NoiseCodec(KEY).receive(Uint8Array.of(0x48, 0x54, 0x54))).toThrow(FrameError);
    });

    it('take the key as base64, whitespace around it', () => {
        expect(keyBytesOf(` ${KEY_TEXT}\n`)).toEqual(KEY);
    });
});

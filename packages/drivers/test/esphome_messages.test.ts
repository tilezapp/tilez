import { describe, expect, it } from 'vitest';
import { ProtobufWriter } from '@tilez/util';
import { COLOR_MODE, decodeDeviceInfo, decodeEntity, decodeHelloResponse, decodeState, encodeHelloRequest, listedDomainOf, MESSAGE, stateDomainOf } from '../src/esphome_messages.ts';
import pico from './fixtures/esphome/pico_temp_sensor.json' with { type: 'json' };

const bytes = (hex: string) : Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const packets = pico.packets.map((packet) => ({ type: packet.type, payload: bytes(packet.payload) }));

describe('ESPHome entities', () => {
    it('reads the Pico sensor\'s list as recorded', () => {
        const entities = packets.flatMap((packet) => {
            const entity = decodeEntity(packet.type, packet.payload);
            return entity ? [entity] : [];
        });

        expect(entities.map((entity) => [entity.domain, entity.name, entity.category])).toEqual([
            ['sensor', 'Temperature', 'none'],
            ['sensor', 'Humidity', 'none'],
            ['sensor', 'Dew Point', 'none'],
            ['sensor', 'WiFi Signal', 'diagnostic'],
            ['sensor', 'Uptime', 'diagnostic'],
            ['button', 'Restart', 'config'],
        ]);
        // ESPHome 2026 no longer sends object_id (the driver names entities by name, EH-2).
        expect(entities.every((entity) => entity.objectId === '')).toBe(true);
        expect(entities[0]).toMatchObject({ key: 899752953, unit: '°C', accuracyDecimals: 1, deviceClass: 'temperature', stateClass: 'measurement' });
        expect(entities[4]).toMatchObject({ icon: 'mdi:timer-outline', unit: 's', stateClass: 'total_increasing' });
        expect(entities[5]).toMatchObject({ domain: 'button', deviceClass: 'restart', icon: 'mdi:restart' });
    });

    it('reads the Pico sensor\'s states as recorded', () => {
        const states = packets.flatMap((packet) => {
            const state = decodeState(packet.type, packet.payload);
            return state ? [state] : [];
        });

        expect(states).toHaveLength(5);
        expect(states[0]).toMatchObject({ domain: 'sensor', key: 899752953, missing: false });
        expect(states[0]?.value).toBeCloseTo(24.6, 4);
        expect(states[3]?.value).toBe(-66);
    });

    it('knows each domain by its list and state messages, and nothing else', () => {
        expect(listedDomainOf(46)).toBe('climate');
        expect(stateDomainOf(47)).toBe('climate');
        expect(listedDomainOf(MESSAGE.listEntitiesDone)).toBeUndefined();
        expect(stateDomainOf(MESSAGE.pingRequest)).toBeUndefined();
        // A lock (58) is not a domain the driver reads.
        expect(decodeEntity(58, new Uint8Array(0))).toBeUndefined();
    });

    it('reads a climate entity with its modes by name, as the air conditioner lists them (spec §1.1)', () => {
        const payload = new ProtobufWriter()
            .string(1, 'air_conditioner')
            .fixed32(2, 1234)
            .string(3, 'Air Conditioner')
            .bool(5, true)
            .uints(7, [0, 1, 2, 3, 4, 5])
            .float(8, 17)
            .float(9, 30)
            .float(10, 0.5)
            .uints(13, [2, 3, 4, 5])
            .uints(14, [0, 1, 2, 3])
            .strings(15, ['silent', 'turbo'])
            .uints(16, [0, 3, 5, 6])
            .strings(17, ['freeze protection'])
            .finish();
        const entity = decodeEntity(46, payload);

        expect(entity).toMatchObject({
            domain: 'climate',
            name: 'Air Conditioner',
            supportsCurrentTemperature: true,
            supportsCurrentHumidity: false,
            modes: ['off', 'heat_cool', 'cool', 'heat', 'fan_only', 'dry'],
            fanModes: ['auto', 'low', 'medium', 'high'],
            customFanModes: ['silent', 'turbo'],
            swingModes: ['off', 'both', 'vertical', 'horizontal'],
            presets: ['none', 'boost', 'eco', 'sleep'],
            customPresets: ['freeze protection'],
            minTemperature: 17,
            maxTemperature: 30,
            targetStep: 0.5,
        });
    });

    it('reads repeated enums packed as well', () => {
        const packed = new ProtobufWriter().fixed32(2, 1).bytes(7, Uint8Array.of(0, 2, 3)).finish();

        expect(decodeEntity(46, packed)).toMatchObject({ modes: ['off', 'cool', 'heat'] });
    });

    it('reads a light\'s color modes, and works them out for an old device', () => {
        const listed = new ProtobufWriter().fixed32(2, 1).string(3, 'Lamp').uints(12, [11, 35]).float(9, 153).float(10, 500).finish();
        const legacy = new ProtobufWriter().fixed32(2, 1).string(3, 'Lamp').bool(5, true).bool(8, true).finish();

        expect(decodeEntity(15, listed)).toMatchObject({ colorModes: [11, 35], minMireds: 153, maxMireds: 500 });
        expect(decodeEntity(15, legacy)).toMatchObject({ colorModes: [COLOR_MODE.onOff | COLOR_MODE.brightness | COLOR_MODE.colorTemperature] });
    });
});

describe('ESPHome states', () => {
    it('reads a climate state, with an empty temperature as NaN', () => {
        const payload = new ProtobufWriter().fixed32(1, 1234).uint(2, 2).float(3, Number.NaN).float(4, 21.5).uint(8, 2).uint(9, 2).uint(12, 5).string(13, 'freeze protection').finish();

        expect(decodeState(47, payload)).toMatchObject({
            domain: 'climate',
            key: 1234,
            value: { mode: 'cool', targetTemperature: 21.5, action: 'cooling', fanMode: 'auto', preset: 'eco', customPreset: 'freeze protection' },
        });
        expect(decodeState(47, payload)?.value).toHaveProperty('currentTemperature', Number.NaN);
    });

    it('reads a light state', () => {
        const payload = new ProtobufWriter().fixed32(1, 9).bool(2, true).float(3, 0.5).uint(11, 35).float(4, 1).float(5, 0.5).float(6, 0).float(8, 250).finish();

        expect(decodeState(24, payload)).toMatchObject({ domain: 'light', value: { on: true, brightness: 0.5, colorMode: 35, red: 1, green: 0.5, blue: 0, colorTemperature: 250 } });
    });

    it('reads a missing state and the switch\'s own field numbers', () => {
        expect(decodeState(25, new ProtobufWriter().fixed32(1, 5).bool(3, true).finish())).toMatchObject({ domain: 'sensor', missing: true });
        expect(decodeState(26, new ProtobufWriter().fixed32(1, 5).bool(2, true).bool(4, true).finish())).toMatchObject({ domain: 'switch', value: true, missing: true });
        expect(decodeState(53, new ProtobufWriter().fixed32(1, 5).string(2, 'Eco').finish())).toMatchObject({ domain: 'select', value: 'Eco', missing: false });
    });

    it('reads a cover and a fan', () => {
        expect(decodeState(22, new ProtobufWriter().fixed32(1, 1).float(3, 0.25).uint(5, 1).finish())).toMatchObject({ value: { position: 0.25, operation: 'opening' } });
        expect(decodeState(23, new ProtobufWriter().fixed32(1, 1).bool(2, true).int32(6, 3).uint(5, 1).finish())).toMatchObject({ value: { on: true, speedLevel: 3, direction: 'reverse' } });
    });
});

describe('ESPHome hello and device info', () => {
    it('says hello with this version of the API', () => {
        const hello = encodeHelloRequest('Tilez');

        expect(Array.from(hello)).toEqual([0x0a, 5, ...Array.from('Tilez', (c) => c.charCodeAt(0)), 0x10, 1, 0x18, 19]);
    });

    it('reads the answers', () => {
        expect(decodeHelloResponse(new ProtobufWriter().uint(1, 1).uint(2, 10).string(3, '2024.4.2').string(4, 'slwf-01pro').finish())).toEqual({ apiVersion: { major: 1, minor: 10 }, serverInfo: '2024.4.2', name: 'slwf-01pro' });
        expect(decodeDeviceInfo(new ProtobufWriter().string(13, 'Temp Sensor').bool(19, true).bool(26, true).finish())).toMatchObject({ friendlyName: 'Temp Sensor', apiEncryptionSupported: true, apiEncryptionProvisionable: true, usesPassword: false });
    });
});

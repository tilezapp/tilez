import { describe, expect, it } from 'vitest';
import type { BrowsedService } from '@tilez/bridge';
import type { Choice } from '@tilez/driver-sdk';
import { parseDashboard, type Dashboard } from '@tilez/model';
import { base64ToBytes } from '@tilez/util';
import type { SetupProbe } from '../../../../src/drivers/setup/driver_probe.ts';
import {
    apiConfigOf,
    configOf,
    connectionNameFrom,
    connectionTo,
    devicesFromServices,
    esphomeOffers,
    isMetrics,
    mergeFound,
    metricsConfigOf,
    movedTo,
    newKey,
    offersFrom,
    typedConfig,
    type EsphomeFound,
    type MetricsPage,
} from '../../../../src/drivers/setup/esphome/esphome_devices.ts';

// A Raspberry Pi Pico W with a temperature sensor, as mDNS announced it (esphome-driver spec §1.2).
const PICO_TXT = {
    friendly_name: 'Temp Sensor 123456',
    version: '2026.10.2',
    mac: '28cdc1123456',
    platform: 'RP2',
    board: 'rpipicow',
    api_encryption_supported: 'Noise_NNpsk0_25519_ChaChaPoly_SHA256',
    api_provisioning: 'zero-psk',
};
const service = (txt: Record<string, string>, addresses = ['fe80::1', '192.168.1.156'], port = 6053) : BrowsedService => ({ name: 'temp-sensor-123456', host: 'temp-sensor-123456.local', port, addresses, txt });

function dashboardWith(connections: Record<string, unknown>) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8 }, connections, screens: [{ name: 'Main', tiles: [] }] }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

const choice = (value: string, label: string, extra: Partial<Choice> = {}) : Choice => ({ value, label, detail: `${value.split('/')[0]} · now`, ...extra });

describe("ESPHome's setup flow (EH-7)", () => {
    it('reads a device from the network: its friendly name, IPv4 address, port, MAC and what it runs', () => {
        expect(devicesFromServices([service(PICO_TXT), service({}, [])])).toEqual([
            { name: 'Temp Sensor 123456', address: '192.168.1.156', port: 6053, mac: '28cdc1123456', about: 'RP2 · 2026.10.2', metrics: 'unknown' },
        ]);
        expect(devicesFromServices([service({ mac: 'not a mac' }, ['10.0.0.9'])])).toEqual([{ name: 'temp-sensor-123456', address: '10.0.0.9', port: 6053, mac: undefined, about: undefined, metrics: 'unknown' }]);
    });

    it('knows a device\'s /metrics page by its instance name or an address, as the water level sensor announced it (§1.3, EH-11)', () => {
        const page = (name: string, addresses: string[], port = 80) : BrowsedService => ({ name, host: `${name}.local`, port, addresses, txt: {} });

        expect(devicesFromServices([service(PICO_TXT)], [page('temp-sensor-123456', ['192.168.1.99'])])[0]?.metrics).toBe(80);
        expect(devicesFromServices([service(PICO_TXT)], [page('other', ['192.168.1.156'], 8080)])[0]?.metrics).toBe(8080);
        expect(devicesFromServices([service(PICO_TXT)], [page('other', ['192.168.1.99'])])[0]?.metrics).toBe('none');
        expect(devicesFromServices([service(PICO_TXT)], [])[0]?.metrics).toBe('none');
    });

    it('changes a configuration\'s way in, keeping its address, MAC and key, but not its port (EH-11)', () => {
        const api = { host: '10.0.0.9', port: 16053, mac: '28cdc1123456', key: 'k' };
        const metrics = metricsConfigOf(api);

        expect(metrics).toEqual({ host: '10.0.0.9', mac: '28cdc1123456', key: 'k', via: 'metrics' });
        expect(isMetrics(metrics)).toBe(true);
        expect(metricsConfigOf(api, 8080)).toMatchObject({ port: 8080 });
        expect(metricsConfigOf(api, 80)).not.toHaveProperty('port');
        expect(apiConfigOf({ ...metrics, port: 8080 })).toEqual({ host: '10.0.0.9', mac: '28cdc1123456', key: 'k' });
        expect(isMetrics(api)).toBe(false);
    });

    it('makes a configuration with the address, the MAC, and the port where it is not the usual one', () => {
        const [pico] = devicesFromServices([service(PICO_TXT)]);
        const [elsewhere] = devicesFromServices([service({}, ['10.0.0.9'], 16053)]);

        expect(configOf(pico!)).toEqual({ host: '192.168.1.156', mac: '28cdc1123456' });
        expect(configOf(elsewhere!)).toEqual({ host: '10.0.0.9', port: 16053 });
    });

    it('takes a typed address with its port, where one is typed', () => {
        expect(typedConfig(' 192.168.1.60 ')).toEqual({ host: '192.168.1.60' });
        expect(typedConfig('127.0.0.1:16053')).toEqual({ host: '127.0.0.1', port: 16053 });
        expect(typedConfig('sensor.local:6053')).toEqual({ host: 'sensor.local' });
        expect(typedConfig('[fe80::1]:16053')).toEqual({ host: 'fe80::1', port: 16053 });
        expect(typedConfig('fe80::1')).toEqual({ host: 'fe80::1' });
        expect(typedConfig('10.0.0.9:99999')).toEqual({ host: '10.0.0.9:99999' });
    });

    it('knows the dashboard\'s connection to a device by its MAC, or by its address without one', () => {
        const [pico] = devicesFromServices([service(PICO_TXT)]);
        const byMac = dashboardWith({ living: { driver: 'esphome', config: { host: '192.168.1.99', mac: '28:CD:C1:12:34:56' } } });
        const byAddress = dashboardWith({ living: { driver: 'esphome', config: { host: '192.168.1.156' } } });
        const otherDriver = dashboardWith({ hub: { driver: 'homey', config: { host: '192.168.1.156', key: 'x' } } });

        expect(connectionTo(byMac, pico!)).toBe('living');
        expect(connectionTo(byAddress, pico!)).toBe('living');
        expect(connectionTo(otherDriver, pico!)).toBeUndefined();
    });

    it('finds a connection\'s device at another address by its MAC', () => {
        const found = devicesFromServices([service(PICO_TXT)]);

        expect(movedTo({ host: '192.168.1.99', mac: '28cdc1123456' }, found)?.address).toBe('192.168.1.156');
        expect(movedTo({ host: '192.168.1.156', mac: '28cdc1123456' }, found)).toBeUndefined();
        expect(movedTo({ host: '192.168.1.99' }, found)).toBeUndefined();
    });

    it('suggests a connection\'s name from the device\'s, and none from an address', () => {
        expect(connectionNameFrom('Temp Sensor 123456')).toBe('temp-sensor-123456');
        expect(connectionNameFrom('living-sensor.local')).toBe('living-sensor-local');
        expect(connectionNameFrom('127.0.0.1')).toBe('esphome');
        expect(connectionNameFrom('fe80::1')).toBe('esphome');
        expect(connectionNameFrom('***')).toBe('esphome');
    });

    it('makes a new key as a YAML has one: 32 random bytes, in base64', () => {
        const first = newKey();

        expect(base64ToBytes(first)).toHaveLength(32);
        expect(newKey()).not.toBe(first);
    });

    it('offers a tile for each entity, by its kind; diagnostics last and not ticked; no buttons or covers (EH-7, EH-10)', () => {
        const groups = offersFrom([
            choice('sensor/Temperature', 'Temperature'),
            choice('sensor/WiFi Signal', 'WiFi Signal', { isDiagnostic: true }),
            choice('light/Lamp', 'Lamp'),
            choice('climate/Air Conditioner', 'Air Conditioner'),
            choice('switch/Beeper', 'Beeper'),
            choice('binary_sensor/Door', 'Door'),
            choice('button/Doorbell', 'Doorbell'),
            choice('cover/Blind', 'Blind'),
        ]);

        expect(groups.map((group) => [group.title, group.items.map((item) => [item.label, item.tile.type, item.isTicked])])).toEqual([
            ['Lights', [['Lamp', 'light', true]]],
            ['Climate', [['Air Conditioner', 'thermostat', true]]],
            ['Switches', [['Beeper', 'switch', true]]],
            ['Sensor values', [['Temperature', 'value', true]]],
            ['States', [['Door', 'status', true]]],
            ['Diagnostics', [['WiFi Signal', 'value', false]]],
        ]);
        expect(groups[3]?.items[0]).toMatchObject({ key: 'sensor/Temperature', detail: 'sensor · now', tile: { params: { entity: 'sensor/Temperature' } } });
    });

    it('gives a value tile the unit and decimals of its entity (driver-setup DS-9)', () => {
        const [values] = offersFrom([choice('sensor/Loop Current', 'Loop Current', { gives: { kind: 'number', unit: 'mA', decimals: 2 } }), choice('light/Lamp', 'Lamp', { gives: { kind: 'light' } })]).filter((group) => group.title === 'Sensor values');
        const [lights] = offersFrom([choice('light/Lamp', 'Lamp', { gives: { kind: 'light' } })]);

        expect(values?.items[0]?.tile).toEqual({ type: 'value', params: { entity: 'sensor/Loop Current' }, options: { unit: 'mA', numberFormat: '0.00' } });
        expect(lights?.items[0]?.tile).toEqual({ type: 'light', params: { entity: 'light/Lamp' } });
    });

    it('offers a switch read through /metrics as a state, since it cannot be switched (EH-11)', () => {
        const groups = offersFrom([choice('switch/Beeper', 'Beeper'), choice('fan/Fan', 'Fan'), choice('binary_sensor/Door', 'Door')], true);

        expect(groups.filter((group) => group.items.length > 0).map((group) => [group.title, group.items.map((item) => [item.label, item.tile.type])])).toEqual([
            ['States', [['Beeper', 'status'], ['Fan', 'status'], ['Door', 'status']]],
        ]);
    });

    it('asks the driver for its entities', async () => {
        const asked: string[] = [];
        const probe: SetupProbe = {
            test: () => Promise.reject(new Error('not asked')),
            choices: async (parameter) => {
                asked.push(parameter);
                return [choice('sensor/Humidity', 'Humidity')];
            },
            dispose: () => undefined,
        };

        expect((await esphomeOffers(probe))[3]?.items.map((item) => item.label)).toEqual(['Humidity']);
        expect(asked).toEqual(['entity']);
    });
});

describe("ESPHome's Find step looks a few times (EH-7)", () => {
    const device = (name: string, address: string, mac: string | undefined, metrics: MetricsPage) : EsphomeFound => ({ name, address, port: 6053, mac, about: undefined, metrics });

    it('adds what a later look finds, and keeps one device once, by its MAC or address', () => {
        const tank = device('Water Level', '10.0.0.29', '10bda38e84e8', 80);
        const pico = device('Temp Sensor', '10.0.0.156', undefined, 'none');

        expect(mergeFound([tank], [pico, { ...tank, address: '10.0.0.30' }]).map((each) => `${each.name}@${each.address}`)).toEqual(['Temp Sensor@10.0.0.156', 'Water Level@10.0.0.30']);
        expect(mergeFound([pico], [pico])).toHaveLength(1);
    });

    it('keeps a /metrics page that one look found and another missed', () => {
        const found = device('Water Level', '10.0.0.29', '10bda38e84e8', 80);
        const missed = { ...found, metrics: 'none' as const };

        expect(mergeFound([found], [missed])[0]?.metrics).toBe(80);
        expect(mergeFound([missed], [found])[0]?.metrics).toBe(80);
        expect(mergeFound([missed], [{ ...found, metrics: 'unknown' }])[0]?.metrics).toBe('unknown');
    });
});

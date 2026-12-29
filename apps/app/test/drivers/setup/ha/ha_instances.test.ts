import { describe, expect, it } from 'vitest';
import type { BrowsedService } from '@tilez/bridge';
import { parseDashboard, type Dashboard } from '@tilez/model';
import { addressOf, configOf, connectionTo, instancesFromServices, offersFromEntities } from '../../../../src/drivers/setup/ha/ha_instances.ts';

const service = (txt: Record<string, string>, addresses = ['fe80::2', '192.168.1.22'], port = 8123) : BrowsedService => ({ name: 'Home', host: 'homeassistant.local', port, addresses, txt });

function dashboardWith(connections: Record<string, unknown>) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8 }, connections, screens: [{ name: 'Main', tiles: [] }] }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

describe("Home Assistant's setup flow (HA-9, HA-12)", () => {
    it('reads an instance from the network: its location, IPv4 address and port', () => {
        expect(instancesFromServices([service({ location_name: 'Home', version: '2026.10.4' }), service({}, [])])).toEqual([{ name: 'Home', address: '192.168.1.22', port: 8123, version: '2026.10.4' }]);
    });

    it('makes a configuration with the port only when it is not 8123', () => {
        const [usual] = instancesFromServices([service({ location_name: 'Home' })]);
        const [other] = instancesFromServices([service({ location_name: 'Cabin' }, ['10.0.0.5'], 8300)]);

        expect(configOf(usual!)).toEqual({ host: '192.168.1.22' });
        expect(configOf(other!)).toEqual({ host: '10.0.0.5', port: 8300 });
    });

    it('says the address as the driver makes it', () => {
        expect(addressOf({ host: '192.168.1.22' })).toBe('http://192.168.1.22:8123');
        expect(addressOf({ host: '192.168.1.22:8300' })).toBe('http://192.168.1.22:8300');
        expect(addressOf({ host: '192.168.1.22', port: 8300 })).toBe('http://192.168.1.22:8300');
        expect(addressOf({ host: 'https://ha.example.com/' })).toBe('https://ha.example.com');
    });

    it("finds the dashboard's connection to an instance, however its address was written", () => {
        const [found] = instancesFromServices([service({ location_name: 'Home' })]);

        expect(connectionTo(dashboardWith({ ha: { driver: 'homeassistant', config: { host: '192.168.1.22', token: 't' } } }), found!)).toBe('ha');
        expect(connectionTo(dashboardWith({ ha: { driver: 'homeassistant', config: { host: '192.168.1.22:8123', token: 't' } } }), found!)).toBe('ha');
        expect(connectionTo(dashboardWith({ ha: { driver: 'homeassistant', config: { host: '192.168.1.22', port: 8300, token: 't' } } }), found!)).toBeUndefined();
        expect(connectionTo(dashboardWith({ hue: { driver: 'hue', config: { host: '192.168.1.22' } } }), found!)).toBeUndefined();
    });

    it('offers lights, switches, thermostats and sensors as their tiles, lights ticked', () => {
        const groups = offersFromEntities([
            { value: 'light.shade_living', label: 'Shade Living', detail: 'light · Living room' },
            { value: 'input_boolean.guest_mode', label: 'Guest mode' },
            { value: 'climate.anna', label: 'Anna' },
            { value: 'sensor.co2', label: 'CO₂' },
            { value: 'camera.patio', label: 'Patio' },
        ]);

        expect(groups.map((group) => [group.title, group.items.map((item) => [item.label, item.tile.type, item.isTicked, item.tile.params])])).toEqual([
            ['Lights', [['Shade Living', 'light', true, { entity: 'light.shade_living' }]]],
            ['Switches', [['Guest mode', 'switch', false, { entity: 'input_boolean.guest_mode' }]]],
            ['Thermostats', [['Anna', 'thermostat', false, { entity: 'climate.anna' }]]],
            ['Sensors', [['CO₂', 'value', false, { entity: 'sensor.co2' }]]],
        ]);
    });
});

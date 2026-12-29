import { describe, expect, it } from 'vitest';
import type { BrowsedService } from '@tilez/bridge';
import type { Choice } from '@tilez/driver-sdk';
import { parseDashboard, type Dashboard } from '@tilez/model';
import { configOf, connectionTo, homeysFromServices, homeyOffers, movedTo, offersFrom } from '../../../../src/drivers/setup/homey/homey_hubs.ts';
import type { SetupProbe } from '../../../../src/drivers/setup/driver_probe.ts';

const ID = '64a1b2c3d4e5f60718293a4b';
const service = (txt: Record<string, string>, addresses = ['fdcc::1', '192.168.1.60']) : BrowsedService => ({ name: 'Homey', host: 'homey.local', port: 80, addresses, txt });

function dashboardWith(connections: Record<string, unknown>) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8 }, connections, screens: [{ name: 'Main', tiles: [] }] }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

// The driver's device choices as it gives them: the role first in `offers` (light, thermostat, record).
const LIGHT: Choice = { value: 'l1', label: 'Shade Living', detail: 'light · Living', offers: ['light', 'onOff', 'level'] };
const ANNA: Choice = { value: 't1', label: 'Anna', detail: 'thermostat · Living', offers: ['thermostat', 'number'] };
const PLUG: Choice = { value: 'p1', label: 'Plug', detail: 'socket · Kitchen', offers: ['record', 'onOff', 'number'] };
const AIR: Choice = { value: 's1', label: 'Air quality', detail: 'sensor · Office · not available', offers: ['record', 'number'] };
const CAMERA: Choice = { value: 'c1', label: 'G3 Flex', detail: 'camera · Garden', offers: ['record', 'video', 'image', 'onOff'] };
const STILL_CAMERA: Choice = { value: 'c2', label: 'Doorbell', detail: 'camera', offers: ['record', 'image'] };
const SPEAKER: Choice = { value: 'sp', label: 'Playroom', detail: 'speaker · Playroom', offers: ['record', 'image', 'text'] };
const PICTURE: Choice = { value: 'image:snapshot', label: 'Picture', gives: { kind: 'image' } };
const VALUES = new Map<string, Choice[]>([
    ['c1', [{ value: 'video:snapshot', label: 'Live video', gives: { kind: 'video' } }, PICTURE, { value: 'alarm_motion', label: 'Motion alarm', detail: 'off', gives: { kind: 'onOff' } }]],
    ['c2', [PICTURE]],
    ['sp', [{ value: 'image:albumart', label: 'Artwork', gives: { kind: 'image' } }]],
    ['p1', [{ value: 'onoff', label: 'Turned on', detail: 'on', gives: { kind: 'onOff' } }, { value: 'measure_power', label: 'Power', detail: '12 W', gives: { kind: 'number', unit: 'W' } }]],
    ['s1', [{ value: 'measure_co2', label: 'CO₂', detail: '640 ppm', gives: { kind: 'number', unit: 'ppm' } }, { value: 'alarm_generic', label: 'Alarm', detail: 'off', gives: { kind: 'onOff' } }, { value: 'volume_set', label: 'Set volume', detail: '0.09 %', gives: { kind: 'number', unit: '%' } }]],
]);

describe("Homey's setup flow (HO-7, HO-11, HO-12)", () => {
    it('reads a Homey from the network: its name, IPv4 address, model and id', () => {
        expect(homeysFromServices([service({ name: "Anna's Homey Pro", model: 'homey5q', id: ID.toUpperCase() }), service({}, [])])).toEqual([
            { name: "Anna's Homey Pro", address: '192.168.1.60', model: 'homey5q', id: ID },
        ]);
    });

    it('makes a configuration with the address and the id', () => {
        const [found] = homeysFromServices([service({ name: 'Homey', id: ID })]);
        const [withoutId] = homeysFromServices([service({ name: 'Homey' })]);

        expect(configOf(found!)).toEqual({ host: '192.168.1.60', homeyId: ID });
        expect(configOf(withoutId!)).toEqual({ host: '192.168.1.60' });
    });

    it("finds the dashboard's connection to a Homey by its id, or by its address without one", () => {
        const [found] = homeysFromServices([service({ name: 'Homey', id: ID })]);

        expect(connectionTo(dashboardWith({ home: { driver: 'homey', config: { host: '10.0.0.9', key: 'k', homeyId: ID } } }), found!)).toBe('home');
        expect(connectionTo(dashboardWith({ home: { driver: 'homey', config: { host: '192.168.1.60', key: 'k' } } }), found!)).toBe('home');
        expect(connectionTo(dashboardWith({ home: { driver: 'homey', config: { host: '192.168.1.60', key: 'k', homeyId: 'another' } } }), found!)).toBeUndefined();
        expect(connectionTo(dashboardWith({ ha: { driver: 'homeassistant', config: { host: '192.168.1.60', token: 't' } } }), found!)).toBeUndefined();
    });

    it('finds where a connection’s Homey went, by its id', () => {
        const found = homeysFromServices([service({ name: 'Homey', id: ID }, ['192.168.1.61'])]);

        expect(movedTo({ host: '192.168.1.60', homeyId: ID }, found)?.address).toBe('192.168.1.61');
        expect(movedTo({ host: '192.168.1.61', homeyId: ID }, found)).toBeUndefined();
        expect(movedTo({ host: '192.168.1.60' }, found)).toBeUndefined();
    });

    it('offers lights ticked, and thermostats, plugs and sensor values (measurements and meters only) not ticked', () => {
        const groups = offersFrom([LIGHT, ANNA, PLUG, AIR], VALUES);

        expect(groups.map((group) => [group.title, group.items.map((item) => [item.label, item.isTicked, item.tile.type, item.tile.params])])).toEqual([
            ['Lights', [['Shade Living', true, 'light', { device: 'l1' }]]],
            ['Thermostats', [['Anna', false, 'thermostat', { device: 't1' }]]],
            ['Plugs and switches', [['Plug', false, 'switch', { device: 'p1', capability: 'onoff' }]]],
            [
                'Sensor values',
                [
                    ['Plug Power', false, 'value', { device: 'p1', capability: 'measure_power' }],
                    ['Air quality CO₂', false, 'value', { device: 's1', capability: 'measure_co2' }],
                ],
            ],
            ['Cameras', []],
        ]);
        expect(groups[3]?.items[1]?.detail).toBe('640 ppm · sensor · Office · not available');
    });

    it("offers each camera's live video, or its picture where it has none, not ticked; not a speaker's album art (HO-16)", () => {
        const groups = offersFrom([CAMERA, STILL_CAMERA, SPEAKER], VALUES);
        const cameras = groups.find((group) => group.title === 'Cameras');

        expect(cameras?.items.map((item) => [item.label, item.detail, item.isTicked, item.tile.type, item.tile.params])).toEqual([
            ['G3 Flex', 'Live video · camera · Garden', false, 'video', { device: 'c1', capability: 'video:snapshot' }],
            ['Doorbell', 'Picture · camera', false, 'image', { device: 'c2', capability: 'image:snapshot' }],
        ]);
    });

    it('asks for the values of devices that are not lights or thermostats only, and leaves out one that cannot be read', async () => {
        const asked: string[] = [];
        const probe: SetupProbe = {
            test: () => Promise.reject(new Error('not asked')),
            choices: (parameter, chosen) => {
                if (parameter === 'device') {
                    return Promise.resolve([LIGHT, ANNA, PLUG, AIR]);
                }

                const device = String(chosen.device);
                asked.push(device);

                return device === 's1' ? Promise.reject(new Error('unavailable')) : Promise.resolve(VALUES.get(device) ?? []);
            },
            dispose: () => undefined,
        };

        const groups = await homeyOffers(probe);

        expect(asked.sort()).toEqual(['p1', 's1']);
        expect(groups[3]?.items.map((item) => item.label)).toEqual(['Plug Power']);
    });
});

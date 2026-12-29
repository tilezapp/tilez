import { describe, expect, it } from 'vitest';
import type { DriverManifest } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { groupByCategory } from '../../src/drivers/driver_groups.ts';

const manifest = (id: string, name: string, category?: DriverManifest['category']) : DriverManifest => ({
    id,
    name,
    version: '1.0.0',
    entry: 'driver.js',
    permissions: { hosts: [], configHosts: [], ws: false, tcp: false },
    ...(category ? { category } : {}),
});

describe('drivers grouped by category (driver-categories.md DC-4)', () => {
    it('lists the categories in their order, then Other, each by name, leaving out empty ones', () => {
        const groups = groupByCategory([
            manifest('b', 'Zeta', 'energy'),
            manifest('c', 'Mystery'),
            manifest('a', 'Alpha', 'energy'),
            manifest('d', 'Hub', 'hubs'),
        ], (item) => item);

        expect(groups.map((group) => [group.title, group.items.map((item) => item.name)])).toEqual([
            ['Hubs', ['Hub']],
            ['Energy', ['Alpha', 'Zeta']],
            ['Other', ['Mystery']],
        ]);
    });

    it('puts the built-in drivers where the owner said (DC-3)', () => {
        const groups = groupByCategory(Object.values(BUILT_IN_MANIFESTS), (item) => item);

        expect(Object.fromEntries(groups.map((group) => [group.title, group.items.map((item) => item.id).sort()]))).toEqual({
            Hubs: ['esphome', 'homeassistant', 'homey', 'hubitat', 'hue', 'mqtt'],
            Weather: ['ambient-weather', 'casa-radar', 'casa-weather'],
            Energy: ['casa-prices', 'evcc', 'homewizardp1', 'uconnect'],
            Climate: ['airgradient', 'anna', 'renson'],
            'Logged data': ['influx', 'tilez-hub'],
            Other: ['demo', 'http-api', 'webserver'],
        });
    });
});

import { describe, expect, it } from 'vitest';
import type { Connection } from '@tilez/model';
import { systemsOf, type ResolvedForSystems } from '../../src/editing/from_systems.ts';

// Add a tile's "From your systems" (editor-usability.md EU-29).

const CONNECTIONS: Record<string, Connection> = {
    'hue-4a2c10': { driver: 'hue', config: {} },
    demo: { driver: 'demo', config: {} },
    'living-room': { driver: 'esphome', config: {} },
    mine: { driver: 'my-hue', config: {} },
    gone: { driver: 'homey', config: {} },
};

const DRIVERS: Record<string, ResolvedForSystems> = {
    hue: { ok: true, builtIn: true, manifest: { name: 'Philips Hue' } },
    demo: { ok: true, builtIn: true, manifest: { name: 'Demo home' } },
    esphome: { ok: true, builtIn: true, manifest: { name: 'ESPHome' } },
    'my-hue': { ok: true, builtIn: false, manifest: { name: 'My Hue' } },
};

const resolve = (driver: string) : ResolvedForSystems => DRIVERS[driver] ?? { ok: false };
const FLOWS = new Set(['hue', 'homeassistant', 'homey', 'esphome']);
const hasFlow = (driver: string, builtIn: boolean) : boolean => builtIn && FLOWS.has(driver);

describe('the systems Add a tile lists', () => {
    it('are the connections whose built-in driver has a setup flow, in the dashboard\'s order, by name and driver', () => {
        expect(systemsOf(CONNECTIONS, resolve, hasFlow)).toEqual([
            { name: 'hue-4a2c10', driverName: 'Philips Hue' },
            { name: 'living-room', driverName: 'ESPHome' },
        ]);
    });

    it('are none without such a connection, so that the group is not shown', () => {
        expect(systemsOf({ demo: { driver: 'demo', config: {} } }, resolve, hasFlow)).toEqual([]);
    });
});

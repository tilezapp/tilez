import { describe, expect, it } from 'vitest';
import type { BrowsedService } from '@tilez/bridge';
import { parseDashboard, type Dashboard } from '@tilez/model';
import { bridgesFromFinder, bridgesFromServices, connectionTo, mergeBridges, movedTo } from '../../../../src/drivers/setup/hue/hue_bridges.ts';

const ID = '001788fffe4a2c10';

const service = (name: string, addresses: string[], bridgeid?: string) : BrowsedService => ({
    name,
    host: 'c429964a2c10.local',
    port: 443,
    addresses,
    txt: bridgeid ? { bridgeid, modelid: 'BSB002' } : {},
});

function dashboardWith(connections: Record<string, unknown>) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8 }, connections, screens: [{ name: 'Main', tiles: [] }] }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

describe('Hue bridges found (HU-22, HU-23)', () => {
    it('reads a bridge from the network with its id and IPv4 address', () => {
        expect(bridgesFromServices([service('Hue Bridge - 4A2C10', ['fe80::1', '192.168.1.42'], '001788FFFE4A2C10'), service('No address', [])])).toEqual([
            { id: ID, name: 'Hue Bridge - 4A2C10', address: '192.168.1.42', isOnline: false },
        ]);
    });

    it("reads Signify's finder, and nothing from an answer it does not understand", () => {
        expect(bridgesFromFinder([{ id: ID, internalipaddress: '192.168.1.42', port: 443 }, { id: 'nonsense' }])).toEqual([{ id: ID, name: 'Hue Bridge - 4A2C10', address: '192.168.1.42', isOnline: true }]);
        expect(bridgesFromFinder({ error: 'rate limited' })).toEqual([]);
    });

    it('lists a bridge found both ways once, as the network found it', () => {
        const network = bridgesFromServices([service('Hue Bridge - 4A2C10', ['192.168.1.42'], ID)]);
        const online = bridgesFromFinder([{ id: ID, internalipaddress: '192.168.1.42' }, { id: '001788fffe000000', internalipaddress: '10.0.0.9' }]);

        expect(mergeBridges(network, online).map((bridge) => [bridge.name, bridge.isOnline])).toEqual([
            ['Hue Bridge - 000000', true],
            ['Hue Bridge - 4A2C10', false],
        ]);
    });

    it("finds the dashboard's connection to a bridge by its id, or by its address without one", () => {
        const [bridge] = bridgesFromServices([service('Hue Bridge - 4A2C10', ['192.168.1.42'], ID)]);

        expect(connectionTo(dashboardWith({ lights: { driver: 'hue', config: { host: '192.168.1.43', key: 'k', bridgeId: ID } } }), bridge!)).toBe('lights');
        expect(connectionTo(dashboardWith({ old: { driver: 'hue', config: { host: '192.168.1.42', key: 'k' } } }), bridge!)).toBe('old');
        expect(connectionTo(dashboardWith({ other: { driver: 'hue', config: { host: '192.168.1.42', key: 'k', bridgeId: '001788fffe000000' } } }), bridge!)).toBeUndefined();
        expect(connectionTo(dashboardWith({ hub: { driver: 'hubitat', config: { host: '192.168.1.42' } } }), bridge!)).toBeUndefined();
    });

    it('finds a bridge that moved, by its id (HU-27)', () => {
        const found = bridgesFromServices([service('Hue Bridge - 4A2C10', ['192.168.1.42'], ID)]);

        expect(movedTo({ host: '192.168.1.43', bridgeId: ID }, found)?.address).toBe('192.168.1.42');
        expect(movedTo({ host: '192.168.1.42', bridgeId: ID }, found)).toBeUndefined();
        expect(movedTo({ host: '192.168.1.43' }, found)).toBeUndefined();
    });
});

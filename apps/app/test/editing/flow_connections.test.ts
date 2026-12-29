import { describe, expect, it } from 'vitest';
import type { DriverCatalog } from '@tilez/driver-host';
import { isBuiltInDriverName } from '@tilez/drivers/config';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { flowConnections } from '../../src/editing/flow_connections.ts';

// Which connections "Start a flow" is offered for (tiles spec TA-10).

const catalog = {
    resolve: (driver: string) => (isBuiltInDriverName(driver) ? { ok: true, manifest: BUILT_IN_MANIFESTS[driver] } : { ok: false, reason: 'not installed' }),
} as unknown as DriverCatalog;

describe('the connections with flows to start', () => {
    it('are the Homeys, not other systems, nor drivers that are not there', () => {
        const connections = { lights: { driver: 'hue', config: {} }, homey: { driver: 'homey', config: {} }, cabin: { driver: 'homey', config: {} }, other: { driver: 'gone', config: {} } };

        expect(flowConnections({ connections }, catalog)).toEqual(['homey', 'cabin']);
        expect(flowConnections({ connections: { lights: connections.lights } }, catalog)).toEqual([]);
        expect(flowConnections({ connections }, undefined)).toEqual([]);
    });
});

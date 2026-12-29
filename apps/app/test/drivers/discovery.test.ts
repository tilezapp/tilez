import { describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { discoverSystems } from '../../src/drivers/discovery.ts';

describe('drivers\' discovery (M-8)', () => {
    it('declares the service types the built-in systems announce', () => {
        expect(BUILT_IN_MANIFESTS.homewizardp1.discovery).toEqual({ mdns: '_hwenergy._tcp', configField: 'host' });
        expect(BUILT_IN_MANIFESTS.anna.discovery).toEqual({ mdns: '_plugwise._tcp', configField: 'host' });
        expect(BUILT_IN_MANIFESTS.hubitat.discovery).toEqual({ mdns: '_hubitat._tcp', configField: 'host' });
        // A real AirGradient announced nothing.
        expect(BUILT_IN_MANIFESTS.airgradient.discovery).toBeUndefined();
    });

    it('offers each system found with its IPv4 address in the configuration', async () => {
        const bridge = createMockBridge({
            services: {
                '_hwenergy._tcp': [
                    { name: 'p1meter-4B5C6D', host: 'p1meter-4B5C6D.local', port: 80, addresses: ['fe80::5e2f:afff:fe4b:5c6d', '192.168.1.98'], txt: { product_type: 'HWE-P1' } },
                    { name: 'kwh-meter', host: 'kwh.local', port: 80, addresses: [], txt: {} },
                ],
            },
        });

        expect(await discoverSystems(bridge, { mdns: '_hwenergy._tcp', configField: 'host' })).toEqual([
            { name: 'kwh-meter', address: 'kwh.local', config: { host: 'kwh.local' } },
            { name: 'p1meter-4B5C6D', address: '192.168.1.98', config: { host: '192.168.1.98' } },
        ]);
        expect(await discoverSystems(bridge, { mdns: '_plugwise._tcp', configField: 'host' })).toEqual([]);
    });
});

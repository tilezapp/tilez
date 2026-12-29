import { describe, expect, it } from 'vitest';
import { createNetworkPolicy, isAllowedAddress } from '../../src/bridge/network_policy.ts';

describe('network policy', () => {
    it('allows the LAN and the internet, but not the machine itself or link-local', () => {
        const policy = createNetworkPolicy([], []);
        for (const address of ['10.0.1.181', '192.168.1.10', '172.16.0.5', 'fd00::1', '93.184.216.34', '2001:db8::1']) {
            expect(isAllowedAddress(policy, address), address).toBe(true);
        }
        for (const address of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '0.0.0.0', '::', '169.254.169.254', 'fe80::1', '224.0.0.251', '255.255.255.255', 'not-an-address']) {
            expect(isAllowedAddress(policy, address), address).toBe(false);
        }
    });

    it('takes the owner\'s allowed ranges over every denial', () => {
        const policy = createNetworkPolicy(['127.0.0.1', '10.0.1.0/24'], ['0.0.0.0/0', '::/0']);

        expect(isAllowedAddress(policy, '127.0.0.1')).toBe(true);
        expect(isAllowedAddress(policy, '10.0.1.181')).toBe(true);
        expect(isAllowedAddress(policy, '10.0.2.1')).toBe(false);
        expect(isAllowedAddress(policy, '93.184.216.34')).toBe(false);
        expect(isAllowedAddress(policy, '2001:db8::1')).toBe(false);
    });

    it('refuses a setting that is not a range', () => {
        expect(() => createNetworkPolicy(['hub.lan'], [])).toThrow('CASA_NET_ALLOW');
        expect(() => createNetworkPolicy([], ['10.0.0.0/40'])).toThrow('CASA_NET_DENY');
    });
});

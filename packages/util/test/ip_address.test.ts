import { describe, expect, it } from 'vitest';
import { isHomeNetworkAddress, isInIpRange, parseIpAddress, parseIpRange } from '../src/ip_address.ts';

const inRange = (address: string, range: string) : boolean => isInIpRange(parseIpAddress(address)!, parseIpRange(range)!);

describe('IP addresses', () => {
    it('parses IPv4 and IPv6, and refuses what is neither', () => {
        expect([...parseIpAddress('10.0.1.181')!]).toEqual([10, 0, 1, 181]);
        expect(parseIpAddress('::1')).toHaveLength(16);
        expect(parseIpAddress('[fe80::1%eth0]')).toHaveLength(16);
        expect(parseIpAddress('2001:db8::8a2e:370:7334')).toHaveLength(16);
        for (const text of ['', '10.0.0', '10.0.0.256', '010.0.0.1', '1:2:3:4:5:6:7:8:9', '1::2::3', 'hub.lan', '::g']) {
            expect(parseIpAddress(text)).toBeNull();
        }
    });

    it('reads an IPv4-mapped IPv6 address as the IPv4 address', () => {
        expect([...parseIpAddress('::ffff:127.0.0.1')!]).toEqual([127, 0, 0, 1]);
        expect([...parseIpAddress('::ffff:7f00:1')!]).toEqual([127, 0, 0, 1]);
        expect(inRange('::ffff:10.1.2.3', '10.0.0.0/8')).toBe(true);
    });

    it('matches ranges by their prefix', () => {
        expect(inRange('10.0.1.181', '10.0.0.0/8')).toBe(true);
        expect(inRange('11.0.0.1', '10.0.0.0/8')).toBe(false);
        expect(inRange('169.254.169.254', '169.254.0.0/16')).toBe(true);
        expect(inRange('172.31.255.255', '172.16.0.0/12')).toBe(true);
        expect(inRange('172.32.0.0', '172.16.0.0/12')).toBe(false);
        expect(inRange('10.0.1.181', '10.0.1.181')).toBe(true);
        expect(inRange('10.0.1.182', '10.0.1.181')).toBe(false);
        expect(inRange('1.2.3.4', '0.0.0.0/0')).toBe(true);
        expect(inRange('fe80::abcd', 'fe80::/10')).toBe(true);
        expect(inRange('fec0::1', 'fe80::/10')).toBe(false);
        expect(inRange('::1', '127.0.0.0/8')).toBe(false);
    });

    it('refuses malformed ranges', () => {
        for (const text of ['10.0.0.0/33', '10.0.0.0/8/1', 'hub/8', '::/129', '10.0.0.0/-1']) {
            expect(parseIpRange(text)).toBeNull();
        }
    });
});

describe('home network addresses', () => {
    it('are the private ranges, the machine itself and link-local, not the internet', () => {
        for (const address of ['192.168.1.20', '10.0.1.5', '172.16.0.1', '172.31.255.254', '127.0.0.1', '169.254.3.4', '::1', 'fd12:3456::1', 'fe80::1%eth0', '::ffff:192.168.1.20']) {
            expect(isHomeNetworkAddress(address), address).toBe(true);
        }

        for (const address of ['8.8.8.8', '172.32.0.1', '81.82.83.84', '2a02:1810::1', '::ffff:8.8.8.8', 'unknown', '']) {
            expect(isHomeNetworkAddress(address), address).toBe(false);
        }
    });
});

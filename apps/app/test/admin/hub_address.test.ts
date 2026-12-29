import { describe, expect, it } from 'vitest';
import { hubAddressOf, isThisComputerOnly } from '../../src/admin/hub_address.ts';

// The hub's address in Add a browser or app (hub-usability.md HB-16).

describe('the hub\'s address to add a browser or app with', () => {
    it('is the page\'s own in a browser, and the app\'s link to the hub in the app, without a slash at its end', () => {
        expect(hubAddressOf({ kind: 'page' }, 'http://192.168.1.10:8180')).toBe('http://192.168.1.10:8180');
        expect(hubAddressOf({ kind: 'app', url: 'http://pi.local:8180/', token: 't' }, 'app://tilez')).toBe('http://pi.local:8180');
    });

    it('is this computer\'s only when it is localhost or a loopback address', () => {
        expect(isThisComputerOnly('http://localhost:8180')).toBe(true);
        expect(isThisComputerOnly('http://127.0.0.1:8180')).toBe(true);
        expect(isThisComputerOnly('http://[::1]:8180')).toBe(true);
        expect(isThisComputerOnly('http://hub.localhost')).toBe(true);
        expect(isThisComputerOnly('http://192.168.1.10:8180')).toBe(false);
        expect(isThisComputerOnly('http://pi.local:8180')).toBe(false);
        expect(isThisComputerOnly('not an address')).toBe(false);
    });
});

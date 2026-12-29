import { describe, expect, it } from 'vitest';
import { connectionSignatureOf, signatureOf, signatureText, valueNowOptions } from '../src/signature.ts';

describe('signatureOf', () => {
    const hubitat = { host: '192.168.1.20', appId: 12, token: 'secret-token', refreshInterval: 30 };
    const temperature = { tagValue: '7', attribute: 'temperature' };

    it('is the same for the same system and source, whatever the credentials and intervals', () => {
        const one = signatureOf('hubitat', hubitat, { ...temperature, id: 'tile-1/value' });
        const other = signatureOf('hubitat', { ...hubitat, token: 'another-token', refreshInterval: 5 }, { ...temperature, id: 'tile-9/main', refreshInterval: 10 });

        expect(one).toMatch(/^[0-9a-f]{16}$/);
        expect(other).toBe(one);
    });

    it('is the same for a value and its past: a history asked for is the same value (demo-driver DM-18)', () => {
        const outside = { device: 'weather-station', value: 'temperature' };

        expect(signatureOf('demo', {}, { ...outside, history: '24h' })).toBe(signatureOf('demo', {}, outside));
        expect(valueNowOptions({ ...outside, history: '24h' })).toEqual(outside);
    });

    it('does not depend on the order of the keys', () => {
        expect(signatureOf('hubitat', { token: 't', appId: 12, host: '192.168.1.20' }, { attribute: 'temperature', tagValue: '7' }))
            .toBe(signatureOf('hubitat', hubitat, temperature));
    });

    it('differs for another system, another source or another driver', () => {
        const base = signatureOf('hubitat', hubitat, temperature);

        expect(signatureOf('hubitat', { ...hubitat, host: '192.168.1.21' }, temperature)).not.toBe(base);
        expect(signatureOf('hubitat', hubitat, { ...temperature, attribute: 'humidity' })).not.toBe(base);
        expect(signatureOf('homewizardp1', { host: '192.168.1.20' }, temperature)).not.toBe(base);
    });

    it('is the same for a Tilez connection with the service key from before and without (public-services SV-2)', () => {
        const outside = { lat: 50.85, lon: 4.35, read: 'current', value: 'temperature' };

        expect(signatureOf('casa-weather', { serviceKey: 'csk_made-up' }, outside)).toBe(signatureOf('casa-weather', {}, outside));
    });

    it('leaves the credentials out of its text', () => {
        expect(signatureText('hubitat', hubitat, temperature)).not.toContain('secret-token');
        expect(signatureText('hubitat', hubitat, temperature)).not.toContain('refreshInterval');
    });

    it('has none for a driver that is not built in', () => {
        expect(signatureOf('my-own-driver', { host: 'x' }, {})).toBeUndefined();
    });

    it('gives a connection one signature for all its sources', () => {
        expect(connectionSignatureOf('hubitat', hubitat)).toBe(connectionSignatureOf('hubitat', { ...hubitat, token: 'other' }));
        expect(connectionSignatureOf('hubitat', hubitat)).not.toBe(signatureOf('hubitat', hubitat, temperature));
    });
});

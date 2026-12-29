import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseIpRange } from '@tilez/util';
import { createPairingSettingsStore, isPin, newPin } from '../../src/pairing/pairing_settings.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

describe('pairing settings (hub-pairing.md HP-6, HP-11)', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-pairing-settings-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('are open on a new hub, and kept as set, the PIN with them', () => {
        const settings = createPairingSettingsStore(dir);

        expect(settings.get()).toEqual({ mode: 'open' });

        settings.set({ mode: 'pin', pin: '042137' });

        expect(createPairingSettingsStore(dir).get()).toEqual({ mode: 'pin', pin: '042137' });
    });

    it('refuses PIN pairing without a PIN of 6 digits, and an unknown mode', () => {
        const settings = createPairingSettingsStore(dir);

        expect(() => settings.set({ mode: 'pin' })).toThrow('PIN');
        expect(() => settings.set({ mode: 'pin', pin: '12345' })).toThrow('6 digits');
        expect(() => settings.set({ mode: 'home' as 'open' })).toThrow('mode');
    });

    it('reads a file that makes no sense as open, as a new hub', async () => {
        await mkdir(path.join(dir, 'pairing'));
        await writeFile(path.join(dir, 'pairing', 'settings.json'), '{"mode":"pin"}');

        expect(createPairingSettingsStore(dir).get()).toEqual({ mode: 'open' });
    });

    it('makes PINs of 6 digits', () => {
        const pins = Array.from({ length: 50 }, newPin);

        expect(pins.every(isPin)).toBe(true);
    });
});

describe('pairing with the hub\'s PIN (HP-7 to HP-9)', () => {
    let casa: TestService;

    beforeEach(async () => {
        // Behind a proxy, so that requests come from the addresses the tests say.
        casa = await startTestService({ proxy: { addresses: [parseIpRange('127.0.0.1')!] } });
        casa.pairingSettings.set({ mode: 'pin', pin: '042137' });
    });

    afterEach(async () => {
        await casa.close();
    });

    const from = (address: string) : Record<string, string> => ({ 'X-Forwarded-Proto': 'https', Host: 'hub.example.com', 'X-Forwarded-For': address });
    const pairApp = (code: string, address = '192.168.1.20') => casa.request('/api/apps/pair', { method: 'POST', body: { code, name: 'Tablet' }, headers: from(address) });
    /** A browser paired with a code, through the proxy: its token. */
    const adminBrowser = async () : Promise<string> => {
        const { code } = await casa.pairing.createCode();
        const answer = await casa.request('/api/pair', { method: 'POST', origin: 'https://hub.example.com', headers: from('192.168.1.30'), body: { code, name: 'Laptop' } });

        return /casa_session=([^;]+)/.exec(String(answer.headers['set-cookie']))?.[1] ?? '';
    };

    it('pairs a browser and an app with the PIN, again and again, and says pin in /api/server', async () => {
        const browser = await casa.request('/api/pair', { method: 'POST', origin: 'https://hub.example.com', headers: from('192.168.1.30'), body: { code: '042137', name: 'Laptop' } });

        expect(browser.status).toBe(200);
        expect(String(browser.headers['set-cookie'])).toContain('casa_session=');
        expect((await pairApp(' 042 137 ')).status).toBe(200);
        expect((await pairApp('042137')).status).toBe(200);
        expect(JSON.parse((await casa.request('/api/server', { headers: from('192.168.1.20') })).body)).toMatchObject({ signIn: ['pin'] });
        expect((await casa.request('/pair', { headers: from('192.168.1.20') })).body).toContain('<label for="code">PIN</label>');
    });

    it('takes a temporary code too, and refuses a wrong PIN', async () => {
        const { code } = await casa.pairing.createCode();

        expect((await pairApp(code)).status).toBe(200);

        const wrong = await pairApp('123456');

        expect(wrong.status).toBe(403);
        expect(JSON.parse(wrong.body)).toEqual({ error: 'That PIN is wrong.' });
    });

    it('stops every address after 30 wrong PINs in an hour, even before the right one, and counts them for the admin page', async () => {
        // Paired before: once the PINs are stopped, so is pairing with a code.
        const token = await adminBrowser();

        // 8 from each address: under the 10 attempts an address has per ten minutes.
        for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4']) {
            for (let attempt = 0; attempt < 8 && address !== '10.0.0.4'; attempt++) {
                expect((await pairApp(String(100000 + attempt), address)).status).toBe(403);
            }
        }

        for (let attempt = 0; attempt < 6; attempt++) {
            expect((await pairApp(String(200000 + attempt), '10.0.0.4')).status).toBe(403);
        }

        const blocked = await pairApp('042137', '10.0.0.5');

        expect(blocked.status).toBe(429);
        expect(JSON.parse(blocked.body)).toEqual({ error: 'Too many wrong PINs. Wait an hour and try again.' });
        // A temporary code from the admin is blocked as well: it is typed in the same field.
        expect((await pairApp((await casa.pairing.createCode()).code, '10.0.0.6')).status).toBe(429);

        const listed = JSON.parse((await casa.request('/api/clients', { token, headers: from('192.168.1.30') })).body) as { pairing: unknown };

        expect(listed.pairing).toEqual({ mode: 'pin', pin: '042137', wrongPins: 30 });
    });

    it('is set on the admin page: a new PIN when none is given, kept when the mode changes', async () => {
        const token = await adminBrowser();
        const set = async (body: unknown) => casa.request('/api/pairing', { method: 'PUT', token, origin: 'https://hub.example.com', headers: from('192.168.1.30'), body });

        expect(JSON.parse((await set({ mode: 'code' })).body)).toMatchObject({ pairing: { mode: 'code', pin: '042137' } });
        expect(JSON.parse((await set({ mode: 'pin' })).body)).toMatchObject({ pairing: { mode: 'pin', pin: '042137' } });

        const renewed = JSON.parse((await set({ mode: 'pin', newPin: true })).body) as { pairing: { pin: string } };

        expect(renewed.pairing.pin).not.toBe('042137');
        expect(isPin(renewed.pairing.pin)).toBe(true);
        expect((await set({ mode: 'pin', pin: '12' })).status).toBe(400);
        expect((await set({ mode: 'home' })).status).toBe(400);
        expect(casa.pairingSettings.get().mode).toBe('pin');
    });
});

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_SESSION_MS, createAdminStore } from '../../src/admin/admin_store.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

describe('the admin password\'s store (hub-pairing.md HP-1, HP-3, HP-5)', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-admin-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('keeps a hash, checks it, and refuses a short password', async () => {
        const admin = createAdminStore(dir);

        expect(admin.hasPassword()).toBe(false);
        expect(await admin.verify('anything at all')).toBe(false);
        await expect(admin.setPassword('short')).rejects.toThrow('at least 8');

        await admin.setPassword('correct horse');

        const again = createAdminStore(dir);

        expect(again.hasPassword()).toBe(true);
        expect(await again.verify('correct horse')).toBe(true);
        expect(await again.verify('Correct horse')).toBe(false);
    });

    it('keeps a session 30 days from its last use, and ends them', () => {
        const admin = createAdminStore(dir);
        const start = new Date('2026-11-13T10:00:00Z');

        admin.startSession('tablet', start);
        admin.startSession('laptop', start);

        const later = new Date(start.getTime() + ADMIN_SESSION_MS - 60_000);

        expect(admin.hasSession('tablet', later)).toBe(true);
        // Used then: 30 days from that.
        expect(admin.hasSession('tablet', new Date(later.getTime() + ADMIN_SESSION_MS - 60_000))).toBe(true);
        expect(admin.hasSession('laptop', new Date(start.getTime() + ADMIN_SESSION_MS + 60_000))).toBe(false);

        admin.endSessions('tablet');

        expect(admin.hasSession('tablet', later)).toBe(true);

        admin.endSession('tablet');

        expect(admin.hasSession('tablet', later)).toBe(false);
    });

    it('signs everyone out when the password is removed', async () => {
        const admin = createAdminStore(dir);

        await admin.setPassword('correct horse');
        admin.startSession('tablet');
        admin.removePassword();

        expect(admin.hasPassword()).toBe(false);
        expect(admin.hasSession('tablet')).toBe(false);
    });
});

describe('the admin password on a hub (HP-2 to HP-5)', () => {
    let casa: TestService;
    let token: string;

    beforeEach(async () => {
        casa = await startTestService();
        token = await casa.pairBrowser('Laptop');
    });

    afterEach(async () => {
        await casa.close();
    });

    const post = (pathname: string, body: unknown, as = token) => casa.request(pathname, { method: 'POST', token: as, origin: casa.origin, body });
    const adminOf = async (as = token) : Promise<unknown> => JSON.parse((await casa.request('/api/admin', { token: as })).body);

    it('without one, lets every paired browser into the admin tasks, and says so', async () => {
        expect(await adminOf()).toEqual({ hasPassword: false, signedIn: true });
        expect((await casa.request('/api/clients', { token })).status).toBe(200);
        // Nothing to sign in to.
        expect((await casa.request('/signin')).headers.location).toBe('/admin');
    });

    it('with one, keeps the admin tasks for a browser signed in with it; the dashboards stay every paired device\'s', async () => {
        expect((await post('/api/admin/password', { password: 'correct horse' })).status).toBe(200);
        // The browser that set it stays in.
        expect(await adminOf()).toEqual({ hasPassword: true, signedIn: true });

        const other = await casa.pairBrowser('Kitchen tablet');

        expect(await adminOf(other)).toEqual({ hasPassword: true, signedIn: false });

        const refused = await casa.request('/api/clients', { token: other });

        expect(refused.status).toBe(403);
        expect(JSON.parse(refused.body)).toEqual({ error: 'The admin password is needed: sign in at /signin.' });
        expect((await casa.request('/api/codes', { method: 'POST', token: other, origin: casa.origin })).status).toBe(403);
        // Not an admin task: the apps' own.
        expect((await casa.request('/api/dashboards', { token: other })).status).toBe(200);

        expect((await post('/api/admin/signin', { password: 'wrong horse' }, other)).status).toBe(403);
        expect((await post('/api/admin/signin', { password: 'correct horse' }, other)).status).toBe(200);
        expect((await casa.request('/api/clients', { token: other })).status).toBe(200);

        expect((await post('/api/admin/signout', {}, other)).status).toBe(200);
        expect((await casa.request('/api/clients', { token: other })).status).toBe(403);
        // Still paired.
        expect(JSON.parse((await casa.request('/api/session', { token: other })).body)).toMatchObject({ paired: true });
    });

    it('pairs a browser that signs in with it, and sends one that is not paired to sign in for the admin page', async () => {
        await post('/api/admin/password', { password: 'correct horse' });
        casa.pairingSettings.set({ mode: 'code' });

        const page = await casa.request('/admin/devices', { accept: 'text/html' });

        expect(page.status).toBe(302);
        expect(page.headers.location).toBe('/signin?next=%2Fadmin%2Fdevices');
        expect((await casa.request('/signin')).body).toContain('Sign in as the admin');
        // The pairing page shows the way there.
        expect((await casa.request('/pair')).body).toContain('Sign in with the admin password');

        const signedIn = await casa.request('/api/admin/signin', { method: 'POST', origin: casa.origin, body: { password: 'correct horse', name: 'Phone' } });
        const cookie = /casa_session=([^;]+)/.exec(String(signedIn.headers['set-cookie']))?.[1] ?? '';

        expect(signedIn.status).toBe(200);
        expect(cookie).not.toBe('');
        expect((await casa.request('/api/clients', { token: cookie })).status).toBe(200);
        expect(casa.logged.some((line) => line.includes('"Phone" signed in as the admin, and was paired'))).toBe(true);
    });

    it('is changed or removed with the current one; a change signs the others out', async () => {
        await post('/api/admin/password', { password: 'correct horse' });

        const other = await casa.pairBrowser('Kitchen tablet');

        await post('/api/admin/signin', { password: 'correct horse' }, other);

        expect((await post('/api/admin/password', { password: 'battery staple' })).status).toBe(403);
        expect((await post('/api/admin/password', { current: 'correct horse', password: 'short' })).status).toBe(400);
        expect((await post('/api/admin/password', { current: 'correct horse', password: 'battery staple' })).status).toBe(200);
        expect(await adminOf()).toEqual({ hasPassword: true, signedIn: true });
        expect(await adminOf(other)).toEqual({ hasPassword: true, signedIn: false });

        expect((await post('/api/admin/password', { current: 'battery staple', password: null })).status).toBe(200);
        expect(await adminOf(other)).toEqual({ hasPassword: false, signedIn: true });
    });

    it('is an admin task in a browser: not with an app\'s token', async () => {
        const app = JSON.parse((await casa.request('/api/apps/pair', { method: 'POST', body: { code: (await casa.pairing.createCode()).code, name: 'Tablet' } })).body) as { token: string };

        expect((await casa.request('/api/admin/password', { method: 'POST', bearer: app.token, body: { password: 'correct horse' } })).status).toBe(403);
    });
});

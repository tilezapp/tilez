import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

describe('app module', () => {
    let casa: TestService;
    let token: string;

    beforeAll(async () => {
        casa = await startTestService();
        token = await casa.pairBrowser();
    });

    afterAll(async () => {
        await casa.close();
    });

    it('serves the bundle with the shells\' sandbox policy under /sandbox/', async () => {
        const worker = await casa.request('/sandbox/driver_worker-AbCd1234.js', { token });
        expect(worker.status).toBe(200);
        expect(worker.headers['content-type']).toBe('text/javascript; charset=utf-8');
        expect(worker.headers['content-security-policy']).toBe("default-src 'none'; script-src 'self' blob:");

        const index = await casa.request('/', { token });
        expect(index.headers['content-security-policy']).toBeUndefined();
        expect(index.headers['cache-control']).toBe('private, no-cache');
        expect(index.headers['x-frame-options']).toBe('DENY');
        expect(index.headers['x-content-type-options']).toBe('nosniff');
        expect((await casa.request('/assets/index-AbCd1234.js', { token })).headers['cache-control']).toContain('immutable');
    });

    it('serves its pages at their paths, with the base their files load from (settings §4.7)', async () => {
        for (const pathname of ['/', '/dash', '/dash/main-tablet', '/dash/Main%20Tablet/', '/settings', '/settings/store', '/admin', '/admin/Kitchen', '/diagnostics', '/account', '/account/signup']) {
            const answer = await casa.request(pathname, { token });
            expect(answer.status, pathname).toBe(200);
            expect(answer.headers['content-type'], pathname).toMatch(/^text\/html/);
            expect(answer.body, pathname).toContain('<head><base href="/"><title>Tilez</title>');
        }

        for (const pathname of ['/dashboard', '/settingsx', '/missing']) {
            expect((await casa.request(pathname, { token })).status, pathname).toBe(404);
        }
    });

    it('sends the old /clients to the admin page, and an unpaired browser to pairing and back to the page it asked for', async () => {
        const clients = await casa.request('/clients', { token });
        expect(clients.status).toBe(302);
        expect(clients.headers.location).toBe('/admin');

        expect((await casa.request('/dash/main-tablet', { accept: 'text/html' })).headers.location).toBe('/pair?next=%2Fdash%2Fmain-tablet');
        expect((await casa.request('/', { accept: 'text/html' })).headers.location).toBe('/pair');
    });

    it('serves nothing outside the bundle', async () => {
        for (const pathname of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/missing.js', '/.env']) {
            expect((await casa.request(pathname, { token })).status, pathname).toBe(404);
        }
    });
});

describe('app module for every browser', () => {
    it('serves the bundle without pairing, and the dashboards still not (cloud-accounts.md)', async () => {
        const casa = await startTestService({ kind: 'tilez-cloud', publicApp: true });

        try {
            expect((await casa.request('/account', { accept: 'text/html' })).status).toBe(200);
            expect((await casa.request('/assets/index-AbCd1234.js')).status).toBe(200);
            expect((await casa.request('/api/dashboards')).status).toBe(401);
        } finally {
            await casa.close();
        }
    });
});

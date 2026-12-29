import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

describe('pairing module', () => {
    let casa: TestService;

    beforeEach(async () => {
        casa = await startTestService();
    });

    afterEach(async () => {
        await casa.close();
    });

    it('sends a browser that is not paired to the pairing page, and gives it nothing else', async () => {
        const page = await casa.request('/', { accept: 'text/html' });
        expect(page.status).toBe(302);
        expect(page.headers.location).toBe('/pair');

        expect((await casa.request('/pair')).body).toContain('Join this Tilez Hub');
        expect((await casa.request('/index.html')).status).toBe(401);
        expect((await casa.request('/sandbox/driver_worker-AbCd1234.js')).status).toBe(401);
        expect((await casa.request('/api/clients')).status).toBe(401);
        expect(JSON.parse((await casa.request('/api/session')).body)).toEqual({ paired: false });
    });

    it('pairs with a code and sets a session cookie scripts cannot read', async () => {
        const { code } = await casa.pairing.createCode();
        const answer = await casa.request('/api/pair', { method: 'POST', origin: casa.origin, body: { code, name: 'Laptop' } });
        const cookie = String(answer.headers['set-cookie']?.[0]);

        expect(answer.status).toBe(200);
        expect(cookie).toMatch(/^casa_session=[A-Za-z0-9_-]{43};/);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('Secure');
        expect(cookie).toContain('SameSite=Strict');

        const token = /casa_session=([^;]+)/.exec(cookie)![1]!;
        expect((await casa.request('/', { token })).body).toContain('<title>Tilez</title>');
        expect(JSON.parse((await casa.request('/api/session', { token })).body)).toMatchObject({ paired: true, client: { name: 'Laptop' } });
        expect((await casa.request('/pair', { token })).status).toBe(302);
        // Paired already: on to the page asked for, only of this server.
        expect((await casa.request('/pair?next=/admin', { token })).headers.location).toBe('/admin');
        expect((await casa.request('/pair?next=//evil.example/x', { token })).headers.location).toBe('/');
    });

    it('refuses a pairing from another site, a wrong code, and too many attempts', async () => {
        const { code } = await casa.pairing.createCode();
        expect((await casa.request('/api/pair', { method: 'POST', body: { code, name: 'x' } })).status).toBe(403);
        expect((await casa.request('/api/pair', { method: 'POST', origin: 'https://evil.example', body: { code, name: 'x' } })).status).toBe(403);

        const statuses: number[] = [];
        for (let attempt = 0; attempt < 11; attempt++) {
            statuses.push((await casa.request('/api/pair', { method: 'POST', origin: casa.origin, body: { code: 'AAAA-AAAA', name: 'x' } })).status);
        }
        expect(statuses.slice(0, 10).every((status) => status === 403)).toBe(true);
        expect(statuses[10]).toBe(429);
        // Even the right code, once the address used up its attempts.
        expect((await casa.request('/api/pair', { method: 'POST', origin: casa.origin, body: { code, name: 'x' } })).status).toBe(429);
    });

    it('lets a paired browser pair another, and revoke it', async () => {
        const first = await casa.pairBrowser('First');
        const made = await casa.request('/api/codes', { method: 'POST', token: first, origin: casa.origin });
        const { code } = JSON.parse(made.body) as { code: string };
        const second = /casa_session=([^;]+)/.exec(
            String((await casa.request('/api/pair', { method: 'POST', origin: casa.origin, body: { code, name: 'Second' } })).headers['set-cookie']?.[0]),
        )![1]!;

        const { clients, self } = JSON.parse((await casa.request('/api/clients', { token: first })).body) as { clients: { id: string; name: string; kind: string }[]; self: string };
        expect(clients.map((client) => [client.name, client.kind])).toEqual([['First', 'browser'], ['Second', 'browser']]);
        const secondId = clients.find((client) => client.name === 'Second')!.id;

        expect((await casa.request(`/api/clients/${secondId}`, { method: 'DELETE', token: first })).status).toBe(403);
        expect((await casa.request(`/api/clients/${secondId}`, { method: 'DELETE', token: first, origin: casa.origin })).status).toBe(200);
        expect((await casa.request('/api/clients', { token: second })).status).toBe(401);

        const own = await casa.request(`/api/clients/${self}`, { method: 'DELETE', token: first, origin: casa.origin });
        expect(String(own.headers['set-cookie']?.[0])).toContain('Max-Age=0');
        expect((await casa.request('/api/clients', { token: first })).status).toBe(401);
    });
});

describe('open pairing', () => {
    it('pairs a browser when it first opens a page, each with its own session', async () => {
        const casa = await startTestService({ openPairing: true });
        const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
        const first = await casa.request('/', { accept: 'text/html', headers: { 'User-Agent': iphone } });
        const second = await casa.request('/', { accept: 'text/html' });

        expect(first.status).toBe(200);
        expect(first.body).toContain('<title>Tilez</title>');
        const tokens = [first, second].map((answer) => /casa_session=([^;]+)/.exec(String(answer.headers['set-cookie']?.[0]))?.[1]);
        expect(new Set(tokens).size).toBe(2);
        expect((await casa.pairing.clients()).map((client) => client.name)).toEqual(['Safari on iPhone', 'Browser']);
        expect((await casa.request('/index.html', { token: tokens[0]! })).status).toBe(200);
        expect(JSON.parse((await casa.request('/api/clients', { token: tokens[0]! })).body)).toMatchObject({ pairing: { mode: 'open' } });
        expect((await casa.request('/pair', { accept: 'text/html' })).headers.location).toBe('/');
        await casa.close();
    });

    it('names an iPad\'s Safari, which joined as a Mac, after its page tells, but not a name given by hand (the Mac\'s results, 2026-12-16-hub-presence)', async () => {
        const casa = await startTestService({ openPairing: true });
        const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
        const joined = await casa.request('/', { accept: 'text/html', headers: { 'User-Agent': ipad } });
        const token = /casa_session=([^;]+)/.exec(String(joined.headers['set-cookie']?.[0]))?.[1] ?? '';
        const tell = (session: string) => casa.request('/api/session/ipad', { method: 'POST', token: session, origin: casa.origin, headers: { 'User-Agent': ipad } });

        expect((await casa.pairing.clients()).map((client) => client.name)).toEqual(['Safari on Mac']);
        expect(JSON.parse((await tell(token)).body)).toMatchObject({ client: { name: 'Safari on iPad' } });
        expect((await casa.pairing.clients()).map((client) => client.name)).toEqual(['Safari on iPad']);

        // Told again, or by one named by hand: as it is.
        expect((await tell(token)).status).toBe(200);
        const named = await casa.pairing.pairWithoutCode('Kitchen iPad');

        expect(JSON.parse((await tell(named.token)).body)).toMatchObject({ client: { name: 'Kitchen iPad' } });
        expect((await casa.pairing.clients()).map((client) => client.name).sort()).toEqual(['Kitchen iPad', 'Safari on iPad']);
        expect((await casa.request('/api/session/ipad', { method: 'POST', origin: casa.origin, headers: { 'User-Agent': ipad } })).status).toBe(401);
        await casa.close();
    });

    it('pairs nothing for requests that are not pages, and only so many per address', async () => {
        const casa = await startTestService({ openPairing: true });

        expect((await casa.request('/index.html')).status).toBe(401);
        expect((await casa.request('/api/clients', { accept: 'application/json' })).status).toBe(401);
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 11; attempt++) {
            statuses.push((await casa.request('/', { accept: 'text/html' })).status);
        }
        expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
        expect(statuses[10]).toBe(429);
        expect(await casa.pairing.clients()).toHaveLength(10);
        await casa.close();
    });
});

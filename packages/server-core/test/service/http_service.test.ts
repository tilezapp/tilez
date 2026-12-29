import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { parseIpRange } from '@tilez/util';
import { createPairingStore } from '../../src/pairing/pairing_store.ts';
import { createService, type ServiceModule } from '../../src/service/http_service.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';
import { SOCKET_PATH, createSocketModule } from '../support/socket_module.ts';

describe('service without a proxy (plain HTTP on this machine, CASA_PROXY_ADDRESSES=off)', () => {
    let casa: TestService;

    beforeAll(async () => {
        casa = await startTestService();
    });

    afterAll(async () => {
        await casa.close();
    });

    it('serves a paired browser over HTTP', async () => {
        const token = await casa.pairBrowser();

        expect(casa.origin).toMatch(/^http:/);
        expect((await casa.request('/', { token })).status).toBe(200);
    });

    it('answers what no module has with 404, and checks the origin of every change', async () => {
        const token = await casa.pairBrowser();

        expect((await casa.request('/api/nothing', { method: 'POST', token, origin: casa.origin })).status).toBe(404);
        expect((await casa.request('/api/codes', { method: 'POST', token, origin: casa.origin.replace('http', 'https') })).status).toBe(403);
        expect((await casa.request('/api/codes', { method: 'POST', token, origin: casa.origin })).status).toBe(200);
    });
});

describe('service behind a reverse proxy', () => {
    const forwarded = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.168.1.42', Host: 'casa.example.com' };

    it('takes the origin from the proxy\'s headers', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('127.0.0.1')!] } });
        const { code } = await casa.pairing.createCode();
        const pair = (origin: string) => casa.request('/api/pair', { method: 'POST', origin, headers: forwarded, body: { code, name: 'Phone' } });

        expect((await pair(casa.origin)).status).toBe(403);
        expect((await pair('https://casa.example.com')).status).toBe(200);
        expect(casa.logged.some((line) => line.includes('192.168.1.42'))).toBe(true);
        await casa.close();
    });

    it('limits an address, whatever port Azure\'s front end writes after it', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('127.0.0.1')!] } });
        const attempt = async (address: string) : Promise<number> =>
            (await casa.request('/api/pair', { method: 'POST', origin: 'https://casa.example.com', headers: { ...forwarded, 'X-Forwarded-For': address }, body: { code: 'WRONG', name: 'Phone' } })).status;

        for (const address of ['81.82.83.84', '[2001:db8::1]']) {
            const statuses: number[] = [];

            for (let port = 50_000; port < 50_011; port++) {
                statuses.push(await attempt(`${address}:${port}`));
            }

            expect(statuses.slice(0, 10)).not.toContain(429);
            expect(statuses.at(-1)).toBe(429);
        }

        // The same addresses without a port, and another one.
        expect(await attempt('81.82.83.84')).toBe(429);
        expect(await attempt('2001:db8::1')).toBe(429);
        expect(await attempt('81.82.83.85')).not.toBe(429);
        await casa.close();
    });

    it('serves nothing that does not come through the proxy', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('192.168.1.5')!] }, modules: () => [createSocketModule()] });

        expect((await casa.request('/pair', { headers: forwarded })).status).toBe(403);
        const socket = new WebSocket(`ws://127.0.0.1:${casa.port}${SOCKET_PATH}`, { headers: { ...forwarded, Origin: 'https://casa.example.com' } });
        const status = await new Promise<number>((resolve) => socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)));
        expect(status).toBe(403);
        expect(casa.logged.some((line) => line.includes('not in CASA_PROXY_ADDRESSES'))).toBe(true);
        await casa.close();
    });
});

describe('a hub\'s pairing, as its admin sets it (hub-pairing.md HP-6, HP-7)', () => {
    const from = (address: string) : Record<string, string> => ({ 'X-Forwarded-Proto': 'https', Host: 'casa.example.com', 'X-Forwarded-For': address });

    it('open: lets in an app and a browser without a code, from anywhere; with codes: asks one, at once', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('127.0.0.1')!] }, openPairing: true });
        const pairApp = (address: string) => casa.request('/api/apps/pair', { method: 'POST', headers: from(address), body: { name: 'Tablet' } });
        const signIn = async () : Promise<unknown> => (JSON.parse((await casa.request('/api/server', { headers: from('192.168.1.20') })).body) as { signIn: unknown }).signIn;
        const page = (address: string) => casa.request('/admin', { headers: { ...from(address), Accept: 'text/html' } });

        expect((await pairApp('192.168.1.20')).status).toBe(200);
        expect((await pairApp('81.82.83.84')).status).toBe(200);
        expect(await signIn()).toEqual(['open']);
        expect((await page('81.82.83.84')).headers['set-cookie']).toBeDefined();

        // Changed while it runs, as the admin page and the command line do.
        casa.pairingSettings.set({ mode: 'code' });

        expect((await pairApp('192.168.1.20')).status).toBe(400);
        expect(await signIn()).toEqual(['code']);

        const outside = await page('10.0.0.7');

        expect(outside.status).toBe(302);
        expect(outside.headers.location).toBe('/pair?next=%2Fadmin');
        expect(outside.headers['set-cookie']).toBeUndefined();
        await casa.close();
    });
});

describe('a hub for the home network, without a proxy (CASA_HOME_NETWORK=on)', () => {
    it('serves a device of the home network directly, over plain http, beside its proxy elsewhere', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('192.168.1.5')!], homeNetwork: true }, openPairing: true });
        // 127.0.0.1 is this machine: a home network's address, not the proxy's.
        const page = await casa.request('/admin', { headers: { Accept: 'text/html' } });

        expect(page.status).toBe(200);
        expect(String(page.headers['set-cookie'])).toContain('casa_session=');
        expect(String(page.headers['set-cookie'])).not.toMatch(/Secure/i);
        // Its origin is the address it used, over http.
        const { code } = await casa.pairing.createCode();
        expect((await casa.request('/api/pair', { method: 'POST', origin: casa.origin, body: { code, name: 'Laptop' } })).status).toBe(200);
        expect(casa.logged.some((line) => line.includes('not the proxy'))).toBe(false);
        await casa.close();
    });

    it('refuses a proxy it does not know, whose visitors would all look at home', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('192.168.1.5')!], homeNetwork: true }, openPairing: true });
        // From 127.0.0.1, not the proxy's address, saying whose request it is: an unknown proxy.
        const page = await casa.request('/admin', { headers: { Accept: 'text/html', 'X-Forwarded-For': '81.82.83.84', 'X-Forwarded-Proto': 'http' } });

        expect(page.status).toBe(403);
        expect(page.headers['set-cookie']).toBeUndefined();
        expect(casa.logged.some((line) => line.includes('not in CASA_PROXY_ADDRESSES: add its address there'))).toBe(true);
        await casa.close();
    });

    it('serves nothing directly with it off', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('192.168.1.5')!], homeNetwork: false } });

        expect((await casa.request('/pair')).status).toBe(403);
        await casa.close();
    });
});

describe('a session cookie over plain http (a hub at http://hub.lan behind a proxy without TLS)', () => {
    it('is Secure over https only, so that a browser keeps it over http', async () => {
        const casa = await startTestService({ proxy: { addresses: [parseIpRange('127.0.0.1')!] }, openPairing: true });
        const cookieOf = async (proto: string) : Promise<string> => {
            const page = await casa.request('/admin', { headers: { 'X-Forwarded-Proto': proto, 'X-Forwarded-For': '192.168.1.20', Host: 'hub.lan', Accept: 'text/html' } });

            return String(page.headers['set-cookie']);
        };

        expect(await cookieOf('https')).toMatch(/; ?Secure/i);

        const plain = await cookieOf('http');

        expect(plain).toContain('casa_session=');
        expect(plain).not.toMatch(/Secure/i);
        expect(plain).toMatch(/HttpOnly/);
        await casa.close();
    });
});

describe('service on Fastify: what the framework does for it', () => {
    let casa: TestService;
    let token: string;

    beforeAll(async () => {
        casa = await startTestService();
        token = await casa.pairBrowser();
    });

    afterAll(async () => {
        await casa.close();
    });

    const dashboardOf = (bytes: number) : string => {
        const text = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] })}\n`;

        return text.replace('"Main"', `"${'M'.repeat(bytes - text.length + 6)}"`);
    };

    /**
     * A body over the limit is refused with 413: the answer, or undefined where the connection was cut.
     * The server answers and closes while a large body is still being sent, which macOS reports to the
     * sender as EPIPE before the answer is read (the Mac's results of 2026-10-27-portrait-on-phones, note 1).
     */
    const refused = async (sending: Promise<{ status: number; body: string }>) : Promise<{ status: number; body: string } | undefined> => {
        const answer = await sending.catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
        if (answer instanceof Error) {
            expect(['EPIPE', 'ECONNRESET']).toContain((answer as NodeJS.ErrnoException).code);

            return undefined;
        }

        expect(answer.status).toBe(413);

        return answer;
    };

    it('takes each route\'s body up to its own limit: 16 KiB, a dashboard 2 MiB', async () => {
        const big = dashboardOf(100 * 1024);
        expect(big.length).toBeGreaterThan(16 * 1024);
        const saved = await casa.request('/api/dashboards/Big', { method: 'PUT', text: big, headers: { 'If-None-Match': '*', 'Content-Type': 'application/json' }, token, origin: casa.origin });
        expect(saved.status).toBe(201);
        expect((await casa.request('/api/dashboards/Big', { token })).body).toBe(big);

        const tooBig = await refused(casa.request('/api/dashboards/Huge', { method: 'PUT', text: 'x'.repeat(2 * 1024 * 1024 + 1), headers: { 'If-None-Match': '*' }, token, origin: casa.origin }));
        if (tooBig) {
            expect(JSON.parse(tooBig.body)).toEqual({ error: 'The request is too large.' });
        }

        await refused(casa.request('/api/pair', { method: 'POST', origin: casa.origin, text: JSON.stringify({ code: 'x', name: 'y'.repeat(20 * 1024) }), headers: { 'Content-Type': 'application/json' } }));
    });

    it('answers HEAD for the app\'s files with their length and no body', async () => {
        const head = await casa.request('/assets/index-AbCd1234.js', { method: 'HEAD', token });
        expect(head.status).toBe(200);
        expect(head.headers['content-length']).toBe(String('console.log(1);'.length));
        expect(head.body).toBe('');
    });

    it('sends its security headers with a 404, and JSON', async () => {
        const missing = await casa.request('/api/nothing', { method: 'POST', token, origin: casa.origin });
        expect(missing.status).toBe(404);
        expect(missing.headers['x-frame-options']).toBe('DENY');
        expect(missing.headers['content-type']).toBe('application/json; charset=utf-8');
        expect(JSON.parse(missing.body)).toEqual({ error: 'not found' });
    });
});

describe('service on Fastify: a route that fails', () => {
    it('answers 500 without the error, and logs what failed', async () => {
        const logged: string[] = [];
        const service = createService({
            pairing: createPairingStore(await mkdtemp(path.join(os.tmpdir(), 'casa-fail-'))),
            modules: [{ name: 'broken', routes: [{ method: 'GET', path: '/api/broken', permission: 'public', handle: () => { throw new Error('the disk is gone'); } }] }],
            proxy: null,
            log: (message) => logged.push(message),
        });
        const port = await service.listen(0, '127.0.0.1');

        const answer = await fetch(`http://127.0.0.1:${port}/api/broken`);
        expect(answer.status).toBe(500);
        expect(await answer.json()).toEqual({ error: 'internal error' });
        expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
        expect(logged).toEqual(['service: GET /api/broken: the disk is gone']);
        await service.close();
    });
});

describe('a display\'s token, and its own connection (displays.md DY-27, DY-30)', () => {
    it('signs a display in nowhere but on its own connection, which needs no page\'s Origin or cookie', async () => {
        let connected = 0;
        const deviceModule: ServiceModule = {
            name: 'device',
            deviceUpgrades: {
                '/device': {
                    connect({ socket }) {
                        connected++;
                        socket.destroy();
                    },
                },
            },
        };
        const casa = await startTestService({ modules: () => [createSocketModule(), deviceModule] });
        const display = await casa.pairing.pairWithoutCode('Kitchen display', new Date(), 'display');
        const app = await casa.pairing.pairWithoutCode('Tablet', new Date(), 'app');
        const sessionOf = async (bearer: string) : Promise<unknown> => (JSON.parse((await casa.request('/api/session', { bearer })).body) as { paired: unknown }).paired;

        // A route: an app's token signs in, a display's does not.
        expect(await sessionOf(app.token)).toBe(true);
        expect(await sessionOf(display.token)).toBe(false);

        // A page's WebSocket (the bridge's stand-in), with the page's Origin: refused to a display's token.
        const refused = new WebSocket(`ws://127.0.0.1:${casa.port}${SOCKET_PATH}`, { headers: { Origin: casa.origin, Authorization: `Bearer ${display.token}` } });
        const status = await new Promise<number>((resolve) => refused.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)));

        expect(status).toBe(401);

        // Its own connection: reached without an Origin or a cookie; the module checks who it is.
        await new Promise<void>((resolve) => {
            const socket = new WebSocket(`ws://127.0.0.1:${casa.port}/device`);

            socket.once('close', () => resolve());
            socket.once('error', () => resolve());
        });

        expect(connected).toBe(1);
        await casa.close();
    });
});

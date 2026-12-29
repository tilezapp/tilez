import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ROLES, may } from '../../src/service/permissions.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';
import { SOCKET_PATH, createSocketModule } from '../support/socket_module.ts';

// Permissions and roles (docs/specs/casa-server.md CS-24, S2): every route as an admin and as a
// reader, and the admin page's change of a device's role.

const dashboard = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] }, null, 2)}\n`;

describe('roles', () => {
    it('give an admin everything, and a reader what a wall tablet needs', async () => {
        expect(ROLES.reader).toEqual(['app', 'dashboards.read', 'bridge']);
        expect(may('admin', 'devices.admin')).toBe(true);
        expect(may('reader', 'dashboards.write')).toBe(false);
        expect(may('reader', 'bridge')).toBe(true);
    });
});

interface RouteCase {
    what: string;
    path: string;
    method?: string;
    text?: string;
    body?: unknown;
    headers?: Record<string, string>;
    /** What a reader gets. */
    reader: number;
}

describe('the permission of every route', () => {
    let casa: TestService;
    let admin: string;
    let reader: string;
    let readerId: string;
    let version: string;

    beforeAll(async () => {
        casa = await startTestService({ modules: () => [createSocketModule()], roles: true });
        admin = await casa.pairBrowser('Admin browser');
        reader = await casa.pairBrowser('Wall tablet');
        readerId = (await casa.pairing.clients()).find((client) => client.name === 'Wall tablet')!.id;
        await casa.pairing.setRole(readerId, 'reader');
        const saved = await casa.request('/api/dashboards/Hall', { method: 'PUT', text: dashboard, headers: { 'If-None-Match': '*' }, token: admin, origin: casa.origin });
        version = (JSON.parse(saved.body) as { version: string }).version;
    });

    afterAll(async () => {
        await casa.close();
    });

    /** Each route, as a page of the server sends it; the dashboard `Hall` exists, and a reader changes nothing. */
    const routes = () : RouteCase[] => [
        { what: 'the app', path: '/', reader: 200 },
        { what: 'the admin page', path: '/admin', reader: 200 },
        { what: 'the session', path: '/api/session', reader: 200 },
        { what: 'what the server is', path: '/api/server', reader: 200 },
        { what: 'the dashboards', path: '/api/dashboards', reader: 200 },
        { what: 'a dashboard', path: '/api/dashboards/Hall', reader: 200 },
        { what: 'saving', path: '/api/dashboards/Hall', method: 'PUT', text: dashboard, headers: { 'If-Match': `"${version}"` }, reader: 403 },
        { what: 'deleting', path: '/api/dashboards/Hall', method: 'DELETE', headers: { 'If-Match': `"${version}"` }, reader: 403 },
        { what: 'renaming', path: '/api/dashboards/Hall/rename', method: 'POST', body: { to: 'Hallway' }, headers: { 'If-Match': `"${version}"` }, reader: 403 },
        { what: 'duplicating', path: '/api/dashboards/Hall/duplicate', method: 'POST', body: { to: 'Hall copy' }, headers: { 'If-Match': `"${version}"` }, reader: 403 },
        { what: 'migrating', path: '/api/dashboards/Hall/migrate', method: 'POST', headers: { 'If-Match': `"${version}"` }, reader: 403 },
        { what: 'the devices', path: '/api/clients', reader: 403 },
        { what: 'a pairing code', path: '/api/codes', method: 'POST', reader: 403 },
        { what: 'a role', path: `/api/clients/${readerId}/role`, method: 'POST', body: { role: 'admin' }, reader: 403 },
        { what: 'unpairing', path: '/api/clients/nobody', method: 'DELETE', reader: 403 },
    ];

    const send = (route: RouteCase, token: string) => casa.request(route.path, {
        method: route.method ?? 'GET',
        token,
        origin: casa.origin,
        ...(route.text === undefined ? {} : { text: route.text }),
        ...(route.body === undefined ? {} : { body: route.body }),
        headers: route.headers ?? {},
    });

    it('lets a reader read, and refuses it the rest, saying why', async () => {
        for (const route of routes()) {
            const answer = await send(route, reader);
            expect(answer.status, route.what).toBe(route.reader);
            if (route.reader === 403) {
                expect((JSON.parse(answer.body) as { error: string }).error, route.what).toMatch(/is a reader on this Tilez Hub/);
            }
        }

        expect(JSON.parse((await casa.request('/api/session', { token: reader })).body)).toMatchObject({ paired: true, client: { name: 'Wall tablet', role: 'reader' } });
        // Nothing was changed.
        expect((await casa.request('/api/dashboards/Hall', { token: admin })).headers.etag).toBe(`"${version}"`);
        expect((await casa.pairing.clients()).find((client) => client.id === readerId)?.role).toBe('reader');
    });

    it('lets an admin past every permission', async () => {
        // The reads and a pairing code: the rest change things, and are tried in the dashboards' and pairing's tests.
        for (const route of routes().filter((entry) => entry.method === undefined || entry.path === '/api/codes')) {
            const answer = await send(route, admin);
            expect(answer.status, route.what).toBeLessThan(400);
        }
    });

    it('opens a WebSocket that asks the bridge\'s permission to a reader: its dashboard\'s drivers reach the devices', async () => {
        const socket = new WebSocket(`${casa.origin.replace(/^http/, 'ws')}${SOCKET_PATH}`, { headers: { Cookie: `casa_session=${reader}`, Origin: casa.origin } });
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve());
            socket.once('unexpected-response', (_request, response) => reject(new Error(`refused: ${response.statusCode}`)));
        });
        socket.close();
    });
});

describe('a device\'s role, on the admin page', () => {
    let casa: TestService;

    beforeAll(async () => {
        casa = await startTestService({ roles: true });
    });

    afterAll(async () => {
        await casa.close();
    });

    it('is admin when paired, and changed by another admin, not by itself', async () => {
        const admin = await casa.pairBrowser('Admin browser');
        const other = await casa.pairBrowser('Kitchen tablet');
        const ids = Object.fromEntries((await casa.pairing.clients()).map((client) => [client.name, client.id]));
        const listed = JSON.parse((await casa.request('/api/clients', { token: admin })).body) as { clients: { name: string; role: string }[] };
        expect(listed.clients.map((client) => [client.name, client.role])).toEqual([['Admin browser', 'admin'], ['Kitchen tablet', 'admin']]);

        const setRole = (id: string, role: unknown) => casa.request(`/api/clients/${id}/role`, { method: 'POST', body: { role }, token: admin, origin: casa.origin });
        const save = () => casa.request(`/api/dashboards/X${Date.now()}`, { method: 'PUT', text: dashboard, headers: { 'If-None-Match': '*' }, token: other, origin: casa.origin });

        const made = await setRole(ids['Kitchen tablet']!, 'reader');
        expect(made.status).toBe(200);
        expect(JSON.parse(made.body)).toMatchObject({ client: { name: 'Kitchen tablet', role: 'reader' } });
        expect(casa.logged.at(-1)).toBe(`pairing: "Admin browser" made ${ids['Kitchen tablet']} a reader`);
        expect((await save()).status).toBe(403);

        // So that the last admin cannot lock everyone out.
        expect((await setRole(ids['Admin browser']!, 'reader')).status).toBe(409);
        expect((await setRole(ids['Kitchen tablet']!, 'owner')).status).toBe(400);
        expect((await setRole('nobody', 'reader')).status).toBe(404);
        expect((await casa.request(`/api/clients/${ids['Kitchen tablet']}/other`, { method: 'POST', body: {}, token: admin, origin: casa.origin })).status).toBe(404);

        expect((await setRole(ids['Kitchen tablet']!, 'admin')).status).toBe(200);
        expect((await save()).status).toBe(201);
    });

    it('is not changed with an app\'s token: an admin task, in a browser', async () => {
        const { code } = await casa.pairing.createCode();
        const { token } = JSON.parse((await casa.request('/api/apps/pair', { method: 'POST', body: { code, name: 'Tilez on SM-X210' } })).body) as { token: string };
        const someone = (await casa.pairing.clients())[0]!.id;

        expect((await casa.request(`/api/clients/${someone}/role`, { method: 'POST', body: { role: 'reader' }, bearer: token })).status).toBe(403);
        expect((await casa.pairing.clients())[0]!.role).toBe('admin');
    });
});

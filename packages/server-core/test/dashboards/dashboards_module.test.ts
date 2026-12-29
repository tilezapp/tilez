import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@tilez/model';
import { isDashboardName } from '../../src/dashboards/dashboard_store.ts';
import type { DashboardChange } from '../../src/dashboards/dashboards_module.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

const dashboard = (name: string) : string => `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name, tiles: [] }] }, null, 2)}\n`;

describe('dashboards module: changes told, and ids (hub-usability.md HB-4 to HB-7)', () => {
    it('says which dashboard was saved, renamed or deleted, with its id, and gives the id out', async () => {
        const changes: DashboardChange[] = [];
        const casa = await startTestService({ onDashboardChange: (_space, change) => changes.push(change) });
        const browser = await casa.pairBrowser();
        const as = { token: browser, origin: casa.origin };
        const put = (text: string, headers: Record<string, string>) => casa.request('/api/dashboards/Kitchen', { method: 'PUT', text, headers, ...as });

        const made = JSON.parse((await put(dashboard('Main'), { 'If-None-Match': '*' })).body) as { version: string; id: string };
        const refused = await put(dashboard('Other'), { 'If-Match': '"0000000000000000"' });
        const changed = JSON.parse((await put(dashboard('Hall'), { 'If-Match': `"${made.version}"` })).body) as { version: string; id: string };
        const migrated = JSON.parse((await casa.request('/api/dashboards/Kitchen/migrate', { method: 'POST', headers: { 'If-Match': `"${changed.version}"` }, ...as })).body) as { version: string };
        const read = await casa.request('/api/dashboards/Kitchen', { token: browser });
        const listed = JSON.parse((await casa.request('/api/dashboards', { token: browser })).body) as { dashboards: { name: string; id: string }[] };
        const renamed = JSON.parse((await casa.request('/api/dashboards/Kitchen/rename', { method: 'POST', body: { to: 'Hall' }, headers: { 'If-Match': `"${migrated.version}"` }, ...as })).body) as { name: string; id: string };
        const copy = JSON.parse((await casa.request('/api/dashboards/Hall/duplicate', { method: 'POST', body: { to: 'Copy' }, headers: { 'If-Match': `"${migrated.version}"` }, ...as })).body) as { id: string };
        await casa.request('/api/dashboards/Hall', { method: 'DELETE', headers: { 'If-Match': `"${migrated.version}"` }, ...as });

        expect(made.id).toMatch(/^[0-9a-f]{16}$/);
        expect(refused.status).toBe(412);
        expect(changed.id).toBe(made.id);
        expect(read.headers['tilez-dashboard-id']).toBe(made.id);
        expect(listed.dashboards).toEqual([expect.objectContaining({ name: 'Kitchen', id: made.id })]);
        expect(renamed).toEqual({ name: 'Hall', id: made.id });
        expect(copy.id).toMatch(/^[0-9a-f]{16}$/);
        expect(copy.id).not.toBe(made.id);
        expect(changes).toEqual([
            { kind: 'saved', name: 'Kitchen', version: made.version, id: made.id },
            { kind: 'saved', name: 'Kitchen', version: changed.version, id: made.id },
            { kind: 'saved', name: 'Kitchen', version: migrated.version, id: made.id },
            { kind: 'renamed', from: 'Kitchen', to: 'Hall', id: made.id },
            { kind: 'deleted', name: 'Hall', id: made.id },
        ]);
        await casa.close();
    });

    it('gives a dashboard kept before ids one, the first time it is read, and keeps it', async () => {
        const casa = await startTestService();
        const browser = await casa.pairBrowser();

        await mkdir(path.join(casa.dataDir, 'dashboards'), { recursive: true });
        await writeFile(path.join(casa.dataDir, 'dashboards', 'Old.json'), dashboard('Main'));

        const first = (JSON.parse((await casa.request('/api/dashboards', { token: browser })).body) as { dashboards: { id: string }[] }).dashboards[0]?.id;
        const again = (await casa.request('/api/dashboards/Old', { token: browser })).headers['tilez-dashboard-id'];

        expect(first).toMatch(/^[0-9a-f]{16}$/);
        expect(again).toBe(first);
        await casa.close();
    });

    it('gives a new dashboard an id of its own, not the one a deleted dashboard of that name had', async () => {
        const casa = await startTestService();
        const browser = await casa.pairBrowser();
        const as = { token: browser, origin: casa.origin };
        const first = JSON.parse((await casa.request('/api/dashboards/Kitchen', { method: 'PUT', text: dashboard('Main'), headers: { 'If-None-Match': '*' }, ...as })).body) as { version: string; id: string };

        await casa.request('/api/dashboards/Kitchen', { method: 'DELETE', headers: { 'If-Match': `"${first.version}"` }, ...as });

        const second = JSON.parse((await casa.request('/api/dashboards/Kitchen', { method: 'PUT', text: dashboard('Main'), headers: { 'If-None-Match': '*' }, ...as })).body) as { id: string };

        expect(second.id).not.toBe(first.id);
        await casa.close();
    });
});

describe('dashboards module', () => {
    let casa: TestService;
    let browser: string;

    beforeEach(async () => {
        casa = await startTestService();
        browser = await casa.pairBrowser();
    });

    afterEach(async () => {
        await casa.close();
    });

    /** A save as the paired browser's page makes it, or as an app (`bearer`, no Origin). */
    const put = (name: string, text: string, headers: Record<string, string>, as: { bearer?: string; origin?: string } = {}) => {
        const sender = as.bearer ? { bearer: as.bearer } : { token: browser, origin: as.origin ?? casa.origin };

        return casa.request(`/api/dashboards/${encodeURIComponent(name)}`, { method: 'PUT', text, headers, ...sender });
    };

    it('keeps a new dashboard, gives it back with its version, and lists it', async () => {
        expect(JSON.parse((await casa.request('/api/dashboards', { token: browser })).body)).toEqual({ dashboards: [] });

        const made = await put('Kitchen tablet', dashboard('Main'), { 'If-None-Match': '*' });
        expect(made.status).toBe(201);
        const { version } = JSON.parse(made.body) as { version: string };
        expect(version).toMatch(/^[0-9a-f]{16}$/);

        const read = await casa.request('/api/dashboards/Kitchen%20tablet', { token: browser });
        expect(read.status).toBe(200);
        expect(read.body).toBe(dashboard('Main'));
        expect(read.headers.etag).toBe(`"${version}"`);

        const listed = JSON.parse((await casa.request('/api/dashboards', { token: browser })).body) as { dashboards: { name: string; version: string }[] };
        expect(listed.dashboards.map((entry) => [entry.name, entry.version])).toEqual([['Kitchen tablet', version]]);
        expect(casa.logged.at(-1)).toBe('dashboards: "Test browser" made "Kitchen tablet" (' + Buffer.byteLength(dashboard('Main')) + ' bytes)');
    });

    it('saves over the version it had, and refuses a save over a newer one (S-5)', async () => {
        const first = JSON.parse((await put('Phone', dashboard('A'), { 'If-None-Match': '*' })).body) as { version: string };
        const second = await put('Phone', dashboard('B'), { 'If-Match': `"${first.version}"` });
        expect(second.status).toBe(200);
        const { version } = JSON.parse(second.body) as { version: string };

        // Another device still has the first version.
        const stale = await put('Phone', dashboard('C'), { 'If-Match': `"${first.version}"` });
        expect(stale.status).toBe(412);
        expect(JSON.parse(stale.body)).toEqual({ error: 'Not saved: it was changed since.', version });
        expect((await casa.request('/api/dashboards/Phone', { token: browser })).body).toBe(dashboard('B'));

        // Overwriting on purpose.
        expect((await put('Phone', dashboard('C'), { 'If-Match': '*' })).status).toBe(200);
        // A new one by a name that is taken.
        expect((await put('Phone', dashboard('D'), { 'If-None-Match': '*' })).status).toBe(412);
    });

    it('refuses what is not a valid dashboard, without a condition, or under a bad name', async () => {
        const invalid = await put('Broken', '{"schemaVersion":1,"screens":[]}', { 'If-None-Match': '*' });
        expect(invalid.status).toBe(422);
        expect(JSON.parse(invalid.body).issues[0]).toMatch(/screens/);

        expect((await put('Unsaid', dashboard('A'), {})).status).toBe(428);
        expect((await put('../outside', dashboard('A'), { 'If-None-Match': '*' })).status).toBe(400);
        expect((await put('.hidden', dashboard('A'), { 'If-None-Match': '*' })).status).toBe(400);
        expect((await casa.request('/api/dashboards/..%2Fsecret', { token: browser })).status).toBe(404);
    });

    it('is for paired clients only, and saves only from a page of this server or an app', async () => {
        expect((await casa.request('/api/dashboards')).status).toBe(401);
        expect((await put('X', dashboard('A'), { 'If-None-Match': '*' }, { origin: 'https://evil.test' })).status).toBe(403);
        expect((await casa.request('/api/dashboards/X', { method: 'PUT', text: dashboard('A'), headers: { 'If-None-Match': '*' }, token: browser })).status).toBe(403);
    });

    it('deletes and renames a dashboard at the version the client had (A-5)', async () => {
        const as = { token: browser, origin: casa.origin };
        const { version } = JSON.parse((await put('Hall', dashboard('A'), { 'If-None-Match': '*' })).body) as { version: string };
        await put('Taken', dashboard('T'), { 'If-None-Match': '*' });
        const rename = (from: string, to: unknown, headers: Record<string, string>) =>
            casa.request(`/api/dashboards/${encodeURIComponent(from)}/rename`, { method: 'POST', body: { to }, headers, ...as });

        expect((await rename('Hall', 'Hallway', {})).status).toBe(428);
        expect((await rename('Hall', 'Hallway', { 'If-Match': '"0000000000000000"' })).status).toBe(412);
        expect((await rename('Hall', 'Taken', { 'If-Match': `"${version}"` })).status).toBe(409);
        expect((await rename('Hall', '../out', { 'If-Match': `"${version}"` })).status).toBe(400);
        expect((await rename('Nowhere', 'Hallway', { 'If-Match': `"${version}"` })).status).toBe(404);
        expect((await rename('Hall', 'Hallway', { 'If-Match': `"${version}"` })).status).toBe(200);
        expect((await casa.request('/api/dashboards/Hall', { token: browser })).status).toBe(404);
        expect((await casa.request('/api/dashboards/Hallway', { token: browser })).body).toBe(dashboard('A'));
        expect(casa.logged.at(-1)).toBe('dashboards: "Test browser" renamed "Hall" to "Hallway"');
        // Only the case changed: the same dashboard, not a taken name.
        expect((await rename('Hallway', 'hallway', { 'If-Match': `"${version}"` })).status).toBe(200);

        const remove = (name: string, headers: Record<string, string>) => casa.request(`/api/dashboards/${name}`, { method: 'DELETE', headers, ...as });
        expect((await remove('hallway', {})).status).toBe(428);
        expect((await remove('hallway', { 'If-Match': '*' })).status).toBe(428);
        expect((await remove('hallway', { 'If-Match': '"0000000000000000"' })).status).toBe(412);
        expect((await remove('hallway', { 'If-Match': `"${version}"` })).status).toBe(200);
        expect((await remove('hallway', { 'If-Match': `"${version}"` })).status).toBe(404);
        const names = JSON.parse((await casa.request('/api/dashboards', { token: browser })).body) as { dashboards: { name: string }[] };
        expect(names.dashboards.map((entry) => entry.name)).toEqual(['Taken']);

        // Only from a page of this server, as every write.
        expect((await casa.request('/api/dashboards/Taken', { method: 'DELETE', headers: { 'If-Match': '"x"' }, token: browser })).status).toBe(403);
    });

    it('duplicates a dashboard at the version the client had, under a free name (casa-server CS-7)', async () => {
        const as = { token: browser, origin: casa.origin };
        const { version } = JSON.parse((await put('Hall', dashboard('A'), { 'If-None-Match': '*' })).body) as { version: string };
        await put('Taken', dashboard('T'), { 'If-None-Match': '*' });
        const duplicate = (from: string, to: unknown, headers: Record<string, string>, sender: Record<string, string> = as) =>
            casa.request(`/api/dashboards/${encodeURIComponent(from)}/duplicate`, { method: 'POST', body: { to }, headers, ...sender });

        expect((await duplicate('Hall', 'Hall copy', {})).status).toBe(428);
        expect((await duplicate('Hall', 'Hall copy', { 'If-Match': '"0000000000000000"' })).status).toBe(412);
        expect((await duplicate('Hall', 'Taken', { 'If-Match': `"${version}"` })).status).toBe(409);
        // A name that differs only in case is taken too, on Linux as well: a device on Windows or macOS could not keep both.
        expect((await duplicate('Hall', 'hall', { 'If-Match': `"${version}"` })).status).toBe(409);
        expect((await duplicate('Hall', '../out', { 'If-Match': `"${version}"` })).status).toBe(400);
        expect((await duplicate('Hall', 42, { 'If-Match': `"${version}"` })).status).toBe(400);
        expect((await duplicate('Nowhere', 'Hall copy', { 'If-Match': `"${version}"` })).status).toBe(404);
        // An admin task: only from a page of this server.
        expect((await duplicate('Hall', 'Hall copy', { 'If-Match': `"${version}"` }, { token: browser })).status).toBe(403);

        const done = await duplicate('Hall', 'Hall copy', { 'If-Match': `"${version}"` });
        expect(done.status).toBe(201);
        expect(JSON.parse(done.body)).toEqual({ name: 'Hall copy', version, id: expect.stringMatching(/^[0-9a-f]{16}$/) });
        expect(casa.logged.at(-1)).toBe('dashboards: "Test browser" duplicated "Hall" as "Hall copy"');
        expect((await casa.request('/api/dashboards/Hall%20copy', { token: browser })).body).toBe(dashboard('A'));

        // Each goes its own way: the copy changed, the original not.
        expect((await put('Hall copy', dashboard('B'), { 'If-Match': `"${version}"` })).status).toBe(200);
        expect((await casa.request('/api/dashboards/Hall', { token: browser })).body).toBe(dashboard('A'));
        const names = JSON.parse((await casa.request('/api/dashboards', { token: browser })).body) as { dashboards: { name: string }[] };
        expect(names.dashboards.map((entry) => entry.name)).toEqual(['Hall', 'Hall copy', 'Taken']);
    });

    it('migrates a dashboard to the current schema version at the version the client had (A-12)', async () => {
        const as = { token: browser, origin: casa.origin };
        const old = `${JSON.stringify({
            schemaVersion: 1,
            grid: { columns: 4 },
            screens: [{ name: 'Main', tiles: [{ type: 'value', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: 'influx', unit: 'F' }, options: { units: [{ text: '°C', convertTo: 'C' }] } }] }],
            connections: { influx: { driver: 'influx', config: {} } },
        }, null, 4)}\n`;
        const { version } = JSON.parse((await put('Old', old, { 'If-None-Match': '*' })).body) as { version: string };
        const listed = () => casa.request('/api/dashboards', { token: browser }).then((answer) => (JSON.parse(answer.body) as { dashboards: { name: string; schemaVersion: number | null; version: string }[] }).dashboards);
        expect((await listed()).map((entry) => [entry.name, entry.schemaVersion])).toEqual([['Old', 1]]);

        const migrate = (name: string, headers: Record<string, string>, sender: Record<string, string> = as) =>
            casa.request(`/api/dashboards/${encodeURIComponent(name)}/migrate`, { method: 'POST', headers, ...sender });
        expect((await migrate('Old', {})).status).toBe(428);
        expect((await migrate('Old', { 'If-Match': '"0000000000000000"' })).status).toBe(412);
        expect((await migrate('Nowhere', { 'If-Match': `"${version}"` })).status).toBe(404);
        // An admin task: only from a page of this server.
        expect((await migrate('Old', { 'If-Match': `"${version}"` }, { token: browser })).status).toBe(403);

        const done = await migrate('Old', { 'If-Match': `"${version}"` });
        expect(done.status).toBe(200);
        expect(JSON.parse(done.body)).toMatchObject({ name: 'Old', from: 1, to: SCHEMA_VERSION });
        const text = (await casa.request('/api/dashboards/Old', { token: browser })).body;
        expect(JSON.parse(text)).toMatchObject({ schemaVersion: SCHEMA_VERSION, screens: [{ tiles: [{ dataSource: { connection: 'influx' }, options: { unit: '°C', transform: 'ftoc(value)' } }] }] });
        expect(text.startsWith(`{\n    "schemaVersion": ${SCHEMA_VERSION}`)).toBe(true);
        expect(text.endsWith('}\n')).toBe(true);
        expect(casa.logged.at(-1)).toBe(`dashboards: "Test browser" migrated "Old" from schema version 1 to ${SCHEMA_VERSION}`);
        expect((await listed())[0]!.schemaVersion).toBe(SCHEMA_VERSION);

        // Already current: nothing written.
        const current = (await listed())[0]!.version;
        const again = await migrate('Old', { 'If-Match': `"${current}"` });
        expect(JSON.parse(again.body)).toMatchObject({ version: current, from: SCHEMA_VERSION, to: SCHEMA_VERSION });
    });

    it('pairs an app with a code: the token in the answer, then used as a bearer token', async () => {
        const { code } = await casa.pairing.createCode();
        const paired = await casa.request('/api/apps/pair', { method: 'POST', body: { code, name: 'Tilez on SM-X210' } });
        expect(paired.status).toBe(200);
        expect(paired.headers['set-cookie']).toBeUndefined();
        const { token, client } = JSON.parse(paired.body) as { token: string; client: { id: string; name: string } };
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(client).toMatchObject({ name: 'Tilez on SM-X210', kind: 'app' });

        // Without an Origin, as the apps send it.
        expect((await put('Wall', dashboard('A'), { 'If-None-Match': '*' }, { bearer: token })).status).toBe(201);
        expect((await casa.request('/api/dashboards/Wall', { bearer: token })).status).toBe(200);
        expect((await put('Wall', dashboard('B'), { 'If-None-Match': '*' }, { bearer: 'x'.repeat(43) })).status).toBe(403);
        expect((await casa.request('/api/dashboards', { bearer: 'x'.repeat(43) })).status).toBe(401);

        // The dashboards' renames and deletes are the app's too (Settings → Dashboards, 2026-11-06); the devices' admin tasks are a browser's only.
        const version = (await casa.request('/api/dashboards/Wall', { bearer: token })).headers.etag!;
        expect((await casa.request('/api/dashboards/Wall/duplicate', { method: 'POST', body: { to: 'Hall' }, headers: { 'If-Match': version }, bearer: token })).status).toBe(201);
        expect((await casa.request('/api/dashboards/Wall/rename', { method: 'POST', body: { to: 'Kitchen' }, headers: { 'If-Match': version }, bearer: token })).status).toBe(200);
        const renamed = (await casa.request('/api/dashboards/Kitchen', { bearer: token })).headers.etag!;
        expect((await casa.request('/api/dashboards/Kitchen', { method: 'DELETE', headers: { 'If-Match': renamed }, bearer: token })).status).toBe(200);
        expect((await casa.request('/api/dashboards/Kitchen', { bearer: token })).status).toBe(404);
        await put('Wall', dashboard('A'), { 'If-None-Match': '*' }, { bearer: token });
        expect((await casa.request('/api/clients', { bearer: token })).status).toBe(403);
        expect((await casa.request('/api/codes', { method: 'POST', bearer: token })).status).toBe(403);
        expect((await casa.request(`/api/clients/${client.id}`, { method: 'DELETE', bearer: token })).status).toBe(403);
        expect((await casa.request('/api/dashboards/Wall', { bearer: token })).status).toBe(200);

        // Revoked like a browser.
        await casa.pairing.revoke((await casa.pairing.clients()).find((entry) => entry.name === 'Tilez on SM-X210')!.id);
        expect((await casa.request('/api/dashboards', { bearer: token })).status).toBe(401);
    });

    it('does not give a page an app token', async () => {
        const { code } = await casa.pairing.createCode();
        expect((await casa.request('/api/apps/pair', { method: 'POST', origin: casa.origin, body: { code, name: 'Page' } })).status).toBe(403);
        expect((await casa.request('/api/apps/pair', { method: 'POST', origin: 'https://evil.test', body: { code, name: 'Page' } })).status).toBe(403);
        // The code is still good for an app.
        expect((await casa.request('/api/apps/pair', { method: 'POST', body: { code, name: 'App' } })).status).toBe(200);
    });
});

describe('pairing an app without a code', () => {
    it('pairs it on an open server, and asks for a code on one that pairs with codes', async () => {
        const open = await startTestService({ openPairing: true });
        try {
            const paired = await open.request('/api/apps/pair', { method: 'POST', body: { name: 'Tilez on iPad' } });
            expect(paired.status).toBe(200);
            const { token, client } = JSON.parse(paired.body) as { token: string; client: { name: string; kind: string } };
            expect(client).toMatchObject({ name: 'Tilez on iPad', kind: 'app' });
            expect((await open.request('/api/dashboards', { bearer: token })).status).toBe(200);
            // A page still gets no app token, open or not.
            expect((await open.request('/api/apps/pair', { method: 'POST', origin: open.origin, body: { name: 'Page' } })).status).toBe(403);
        } finally {
            await open.close();
        }

        const withCodes = await startTestService();
        try {
            const refused = await withCodes.request('/api/apps/pair', { method: 'POST', body: { name: 'Tilez on iPad' } });
            expect(refused.status).toBe(400);
            expect(refused.body).toContain('This hub needs a code');
            expect((await withCodes.request('/api/apps/pair', { method: 'POST', body: { code: '', name: 'Tilez on iPad' } })).status).toBe(400);
        } finally {
            await withCodes.close();
        }
    });
});

describe('dashboard names', () => {
    it('takes names as people give them, and nothing that leaves the folder or hides', async () => {
        for (const name of ['Kitchen tablet', 'phone-2', 'Main_1', 'a', 'v1.2']) {
            expect(isDashboardName(name), name).toBe(true);
        }
        for (const name of ['', '.hidden', '../x', 'a/b', 'a\\b', 'trailing.', 'trailing ', 'x'.repeat(65)]) {
            expect(isDashboardName(name), name).toBe(false);
        }
    });
});

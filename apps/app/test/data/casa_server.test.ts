import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockBridge, type Bridge, type HttpRequest } from '@tilez/bridge';
import { parseDashboard } from '@tilez/model';
import { SERVER_PATH, describeServerInfo, duplicateServerDashboard, pairWithServer, readServerInfo, serverLink, setAdminPassword, setHubPairing, signInToServer, deviceName } from '../../src/data/casa_server.ts';
import { DASHBOARD_PATH, adoptDashboard, loadFromServer, readSource, saveDashboard, startingDashboard } from '../../src/data/dashboard.ts';
import { readDeviceDashboard } from '../../src/data/device_store.ts';
import { changeInStore } from '../../src/data/stores.ts';

// The app's side of the Tilez Hub's dashboards, in a native shell: through the bridge's
// `net.http`, with the token from pairing. A small stand-in for the server keeps the dashboards.

const file = (label: string) : string => `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: label, tiles: [] }] }, null, 2)}\n`;
const decode = (bytes: Uint8Array | null | undefined) : string => new TextDecoder().decode(bytes ?? undefined);

/** The server: dashboards by name with a version each; requests are recorded. */
function setup() {
    const stored = new Map<string, { text: string; version: number }>();
    const requests: HttpRequest[] = [];
    const bridge = createMockBridge({
        http: async (request) => {
            requests.push(request);
            const path = new URL(request.url).pathname;
            const reply = (status: number, value: unknown, headers: Record<string, string> = {}) => ({ status, body: new TextEncoder().encode(JSON.stringify(value)), headers });
            if (path === '/api/apps/pair') {
                const { code } = JSON.parse(decode(request.body)) as { code: string };

                return code === 'ABCD-EFGH' ? reply(200, { client: { name: 'x' }, token: 't'.repeat(43) }) : reply(403, { error: 'That code is wrong or has expired.' });
            }
            if (request.headers?.authorization !== `Bearer ${'t'.repeat(43)}`) {
                return reply(401, { error: 'not paired' });
            }

            const name = decodeURIComponent(path.slice('/api/dashboards/'.length));
            const entry = stored.get(name);
            if (request.method === 'GET') {
                return entry ? { status: 200, body: new TextEncoder().encode(entry.text), headers: { etag: `"v${entry.version}"` } } : reply(404, { error: 'No such dashboard.' });
            }

            const ifMatch = request.headers['if-match'];
            const isNew = request.headers['if-none-match'] === '*';
            const allowed = isNew ? !entry : ifMatch === '*' || ifMatch === `"v${entry?.version}"`;
            if (!allowed) {
                return reply(412, { error: 'Not saved: it was changed since.', version: entry ? `v${entry.version}` : undefined });
            }

            const version = (entry?.version ?? 0) + 1;
            stored.set(name, { text: decode(request.body), version });

            return reply(entry ? 200 : 201, { name, version: `v${version}` });
        },
    });

    return { bridge, stored, requests };
}

async function paired(bridge: Bridge) : Promise<void> {
    await pairWithServer(bridge, 'https://casa.example/ignored/path', 'ABCD-EFGH', 'Tilez on SM-X210');
}

describe('the Tilez Hub from a native shell', () => {
    beforeEach(() => {
        // A native shell announces itself; without it the app takes itself for a page of the server.
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });
    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    it('pairs with a code and keeps the server and the token', async () => {
        const { bridge, requests } = setup();
        expect(await serverLink(bridge)).toBeUndefined();

        await expect(pairWithServer(bridge, 'https://casa.example', 'WRONG', 'x')).rejects.toThrow('That code is wrong or has expired.');
        await paired(bridge);

        expect(requests.at(-1)).toMatchObject({ method: 'POST', url: 'https://casa.example/api/apps/pair' });
        expect(await serverLink(bridge)).toEqual({ kind: 'app', url: 'https://casa.example', token: 't'.repeat(43) });
        expect(JSON.parse(decode(await bridge.storage.read(SERVER_PATH)))).toEqual({ url: 'https://casa.example', token: 't'.repeat(43) });
    });

    it('loads a dashboard by name with its version, and starts from the server when the copy is gone', async () => {
        const { bridge, stored } = setup();
        await paired(bridge);
        stored.set('Wall', { text: file('Main'), version: 3 });

        const dashboard = await loadFromServer(bridge, 'Wall');
        expect(dashboard.screens[0]!.name).toBe('Main');
        expect(await readSource(bridge)).toEqual({ kind: 'casa', name: 'Wall', version: 'v3' });

        await bridge.storage.remove(DASHBOARD_PATH);
        expect((await startingDashboard(bridge))?.screens[0]!.name).toBe('Main');
    });

    it('changes another dashboard over the version it read, reading again once when it was saved in between (L-14)', async () => {
        const { bridge, stored, requests } = setup();
        await paired(bridge);
        stored.set('Phone', { text: file('Main'), version: 1 });

        // Another device saves while the first change is made: the second try goes over v2.
        let calls = 0;
        await changeInStore(bridge, 'casa', 'Phone', (text) => {
            if (calls++ === 0) {
                stored.set('Phone', { text: file('Theirs'), version: 2 });
            }

            return text.replace('"Main"', '"Mine"').replace('"Theirs"', '"Theirs and mine"');
        });
        expect(calls).toBe(2);
        expect(requests.at(-1)!.headers).toMatchObject({ 'if-match': '"v2"' });
        expect(JSON.parse(stored.get('Phone')!.text).screens[0].name).toBe('Theirs and mine');
        expect(await readSource(bridge)).toBeUndefined();

        // Saved in between every time: given up after the second try.
        await expect(changeInStore(bridge, 'casa', 'Phone', (text) => {
            stored.set('Phone', { text: file('Theirs'), version: stored.get('Phone')!.version + 1 });

            return text;
        })).rejects.toThrow('was changed on the Tilez Hub');
    });

    it('saves back over the version it had, and is told when another device saved since (S-5)', async () => {
        const { bridge, stored, requests } = setup();
        await paired(bridge);
        stored.set('Wall', { text: file('Main'), version: 1 });
        const loaded = await loadFromServer(bridge, 'Wall');
        const edited = { ...loaded, screens: [{ ...loaded.screens[0]!, name: 'Edited' }] };

        const saved = await saveDashboard(bridge, edited, new Map(), { kind: 'server', store: 'casa', name: 'Wall', condition: { version: 'v1' } });
        expect(saved.status).toBe('saved');
        expect(requests.at(-1)!.headers).toMatchObject({ 'if-match': '"v1"', authorization: `Bearer ${'t'.repeat(43)}` });
        expect(JSON.parse(stored.get('Wall')!.text).screens[0].name).toBe('Edited');
        expect(await readSource(bridge)).toEqual({ kind: 'casa', name: 'Wall', version: 'v2' });

        // Another device saves; this one still has v2.
        stored.set('Wall', { text: file('Theirs'), version: 3 });
        const again = { ...edited, screens: [{ ...edited.screens[0]!, name: 'Mine' }] };
        const refused = await saveDashboard(bridge, again, new Map(), { kind: 'server', store: 'casa', name: 'Wall', condition: { version: 'v2' } });
        expect(refused).toEqual({ status: 'changed elsewhere', current: 'v3' });
        expect(JSON.parse(stored.get('Wall')!.text).screens[0].name).toBe('Theirs');
        expect(parseDashboard(decode(await bridge.storage.read(DASHBOARD_PATH))).ok && JSON.parse(decode(await bridge.storage.read(DASHBOARD_PATH))).screens[0].name).toBe('Edited');

        // Replacing theirs on purpose.
        expect((await saveDashboard(bridge, again, new Map(), { kind: 'server', store: 'casa', name: 'Wall', condition: 'overwrite' })).status).toBe('saved');
        expect(JSON.parse(stored.get('Wall')!.text).screens[0].name).toBe('Mine');
    });

    it('saves a dashboard from elsewhere as a new one on the server (S-1, S-2), not over one with that name', async () => {
        const { bridge, stored } = setup();
        await paired(bridge);
        const dashboard = await adoptDashboard(bridge, file('Phone'), { kind: 'url', url: 'https://example.com/phone.json' });

        expect((await saveDashboard(bridge, dashboard, new Map(), { kind: 'server', store: 'casa', name: 'Phone', condition: 'new' })).status).toBe('saved');
        expect(await readSource(bridge)).toEqual({ kind: 'casa', name: 'Phone', version: 'v1' });
        expect(stored.has('Phone')).toBe(true);

        expect(await saveDashboard(bridge, dashboard, new Map(), { kind: 'server', store: 'casa', name: 'Phone', condition: 'new' })).toEqual({ status: 'name taken' });
    });

    it('saves on this device, under its name, without the server; a new name only if it is free', async () => {
        const { bridge, requests } = setup();
        const dashboard = await adoptDashboard(bridge, file('Local'), { kind: 'device', name: 'Kitchen' });
        const edited = { ...dashboard, screens: [{ ...dashboard.screens[0]!, name: 'Edited' }] };

        expect((await saveDashboard(bridge, edited, new Map(), { kind: 'device', name: 'Kitchen', isNew: false })).status).toBe('saved');
        expect(JSON.parse(decode(await bridge.storage.read(DASHBOARD_PATH))).screens[0].name).toBe('Edited');
        expect(JSON.parse((await readDeviceDashboard(bridge, 'Kitchen'))!).screens[0].name).toBe('Edited');
        expect(await readSource(bridge)).toEqual({ kind: 'device', name: 'Kitchen' });
        expect(requests).toEqual([]);

        // "Save as": not over another dashboard, in any case of its name.
        expect(await saveDashboard(bridge, edited, new Map(), { kind: 'device', name: 'kitchen', isNew: true })).toEqual({ status: 'name taken' });
        expect((await saveDashboard(bridge, edited, new Map(), { kind: 'device', name: 'Kitchen copy', isNew: true })).status).toBe('saved');
        expect(await readSource(bridge)).toEqual({ kind: 'device', name: 'Kitchen copy' });
    });
});

describe('what a Tilez Hub is and offers (casa-server CS-3)', () => {
    /** A server that answers `GET /api/server` with `info` (a status alone: it does not know the request). */
    function serverSaying(info: unknown) {
        const requests: HttpRequest[] = [];
        const bridge = createMockBridge({
            http: async (request) => {
                requests.push(request);
                if (typeof info === 'number') {
                    return { status: info, body: new TextEncoder().encode('{"error":"not found"}'), headers: {} };
                }

                return { status: 200, body: new TextEncoder().encode(typeof info === 'string' ? info : JSON.stringify(info)), headers: {} };
            },
        });

        return { bridge, requests };
    }

    beforeEach(() => {
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });
    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    it('asks a server at an address before pairing, without a token', async () => {
        const { bridge, requests } = serverSaying({ kind: 'tilez-hub', version: '0.1.0+abcdef1', offers: ['dashboards', 'admin', 'bridge'], signIn: ['code'] });

        const info = await readServerInfo(bridge, ' https://casa.example/admin ');
        expect(info).toEqual({ kind: 'tilez-hub', version: '0.1.0+abcdef1', offers: ['dashboards', 'admin', 'bridge'], signIn: ['code'] });
        expect(requests[0]).toMatchObject({ method: 'GET', url: 'https://casa.example/api/server' });
        expect(requests[0]!.headers?.authorization).toBeUndefined();
        expect(describeServerInfo(info!)).toBe('Tilez Hub 0.1.0');
    });

    it('keeps a hub\'s name, where it says one (hub-usability.md HB-11)', async () => {
        const named = await readServerInfo(serverSaying({ kind: 'tilez-hub', version: '1', offers: [], signIn: ['open'], name: ' Pi in the hall ' }).bridge, 'http://pi.local');
        const blank = await readServerInfo(serverSaying({ kind: 'tilez-hub', version: '1', offers: [], signIn: ['open'], name: ' ' }).bridge, 'http://pi.local');

        expect(named?.name).toBe('Pi in the hall');
        expect(blank).not.toHaveProperty('name');
    });

    it('asks the server this device is paired with, with its token', async () => {
        const { bridge, requests } = serverSaying({ kind: 'tilez-cloud', version: '0.1.0', offers: ['dashboards', 'admin'], signIn: ['code'] });

        const info = await readServerInfo(bridge, { kind: 'app', url: 'https://casa.example', token: 't'.repeat(43) });
        expect(requests[0]!.headers?.authorization).toBe(`Bearer ${'t'.repeat(43)}`);
        expect(describeServerInfo(info!)).toBe('Tilez Cloud 0.1.0');
    });

    it('takes a server that does not say, or says something else, for one that does not say', async () => {
        expect(await readServerInfo(serverSaying(404).bridge, 'https://old.example')).toBeUndefined();
        expect(await readServerInfo(serverSaying('<html>').bridge, 'https://web.example')).toBeUndefined();
        expect(await readServerInfo(serverSaying({ version: '1' }).bridge, 'https://web.example')).toBeUndefined();
        // What this app does not know yet is kept, and shown as it is.
        const later = await readServerInfo(serverSaying({ kind: 'tilez-pico', offers: ['dashboards', 'spaces', 3], signIn: ['open'] }).bridge, 'http://192.168.1.6');
        expect(later).toEqual({ kind: 'tilez-pico', version: '', offers: ['dashboards', 'spaces'], signIn: ['open'] });
        expect(describeServerInfo(later!)).toBe('Tilez Pico');
        expect(describeServerInfo({ kind: 'casa-moon', version: '', offers: [], signIn: [] })).toBe('casa-moon');
    });

    it('names the kinds servers said before the split (casa-server CS-3) by the new names', () => {
        const named = (kind: string) : string => describeServerInfo({ kind, version: '', offers: [], signIn: [] });

        expect(named('local-admin')).toBe('Tilez Hub');
        expect(named('public-server')).toBe('Tilez Cloud');
        expect(named('tiny-store')).toBe('Tilez Pico');
    });
});

describe('duplicating a dashboard on the server (casa-server CS-7)', () => {
    it('sends the new name and the version, and reads the answers', async () => {
        const statuses = [201, 409, 412, 404];
        const requests: HttpRequest[] = [];
        const bridge = createMockBridge({
            http: async (request) => {
                requests.push(request);

                return { status: statuses[requests.length - 1]!, body: new TextEncoder().encode('{}'), headers: {} };
            },
        });
        const link = { kind: 'app', url: 'https://casa.example', token: 't'.repeat(43) } as const;

        expect(await duplicateServerDashboard(bridge, link, 'Hall tablet', 'Hall copy', 'v1')).toEqual({ ok: true });
        expect(requests[0]).toMatchObject({ method: 'POST', url: 'https://casa.example/api/dashboards/Hall%20tablet/duplicate', headers: { 'if-match': '"v1"' } });
        expect(JSON.parse(decode(requests[0]!.body))).toEqual({ to: 'Hall copy' });
        expect(await duplicateServerDashboard(bridge, link, 'Hall tablet', 'Taken', 'v1')).toEqual({ ok: false, why: 'taken' });
        expect(await duplicateServerDashboard(bridge, link, 'Hall tablet', 'Hall copy', 'v0')).toEqual({ ok: false, why: 'changed' });
        expect(await duplicateServerDashboard(bridge, link, 'Gone', 'Hall copy', 'v1')).toEqual({ ok: false, why: 'missing' });
    });
});

describe('a Tilez Hub\'s pairing and admin password (hub-pairing.md HP-5, HP-8)', () => {
    it('are set with what is asked in the body, and a refusal is thrown in the words of the server', async () => {
        const requests: HttpRequest[] = [];
        const answers = [
            { status: 200, body: '{"pairing":{"mode":"pin","pin":"042137","wrongPins":0}}' },
            { status: 200, body: '{"hasPassword":true}' },
            { status: 403, body: '{"error":"The current password is wrong."}' },
        ];
        const bridge = createMockBridge({
            http: async (request) => {
                requests.push(request);
                const answer = answers[requests.length - 1]!;

                return { status: answer.status, body: new TextEncoder().encode(answer.body), headers: {} };
            },
        });
        const link = { kind: 'app', url: 'https://casa.example', token: 't'.repeat(43) } as const;

        expect(await setHubPairing(bridge, link, { mode: 'pin', newPin: true })).toEqual({ mode: 'pin', pin: '042137', wrongPins: 0 });
        expect(requests[0]).toMatchObject({ method: 'PUT', url: 'https://casa.example/api/pairing' });
        expect(JSON.parse(decode(requests[0]!.body))).toEqual({ mode: 'pin', newPin: true });

        await setAdminPassword(bridge, link, undefined, 'correct horse');
        expect(JSON.parse(decode(requests[1]!.body))).toEqual({ password: 'correct horse' });
        await expect(setAdminPassword(bridge, link, 'wrong', null)).rejects.toThrow('Removing the admin password failed: The current password is wrong.');
        expect(JSON.parse(decode(requests[2]!.body))).toEqual({ current: 'wrong', password: null });
    });
});

describe('a Tilez Hub with users, before 2026-11-13 (casa-server CS-19)', () => {
    beforeEach(() => {
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });
    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    it('signs the app in without keeping the password, and says why it was refused', async () => {
        const requests: HttpRequest[] = [];
        const bridge = createMockBridge({
            http: async (request) => {
                requests.push(request);
                const { password } = JSON.parse(decode(request.body)) as { password: string };
                const answer = password === 'correct horse' ? { status: 200, body: { token: 't'.repeat(43) } } : { status: 403, body: { error: 'That name or password is wrong.' } };

                return { status: answer.status, body: new TextEncoder().encode(JSON.stringify(answer.body)), headers: {} };
            },
        });

        await expect(signInToServer(bridge, 'https://casa.example', 'Anna', 'wrong', 'Tilez on SM-X210')).rejects.toThrow('Signing in failed: That name or password is wrong.');
        expect(await serverLink(bridge)).toBeUndefined();

        await signInToServer(bridge, 'https://casa.example/admin', ' Anna ', 'correct horse', 'Tilez on SM-X210');
        expect(requests.at(-1)).toMatchObject({ method: 'POST', url: 'https://casa.example/api/apps/signin' });
        expect(requests.at(-1)!.headers?.authorization).toBeUndefined();
        expect(JSON.parse(decode(requests.at(-1)!.body))).toEqual({ user: 'Anna', password: 'correct horse', device: 'Tilez on SM-X210' });
        const kept = decode(await bridge.storage.read(SERVER_PATH));
        expect(JSON.parse(kept)).toEqual({ url: 'https://casa.example', token: 't'.repeat(43) });
        expect(kept).not.toContain('correct horse');
    });
});

describe('the name a device pairs as', () => {
    it('says Tilez, and the kind of device in words', () => {
        expect(deviceName({ platform: 'win32', model: 'Windows_NT x86_64' })).toBe('Tilez on Windows');
        expect(deviceName({ platform: 'darwin', model: 'Darwin arm64' })).toBe('Tilez on Mac');
        expect(deviceName({ platform: 'ios', model: 'iPad13,16' })).toBe('Tilez on iPad');
        expect(deviceName({ platform: 'android', model: 'SM-X710' })).toBe('Tilez on SM-X710');
    });
});

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hubKeyPair, makeHubRelease, type HubKeyPair, type MadeHubRelease } from '@tilez/server-core/testing/hub-release';
import { startTestService, type TestService } from '@tilez/server-core/testing';
import { createHubUpdater } from '../../src/updates/hub_updater.ts';
import { createHubUpdatesStore, type HubUpdatesStore } from '../../src/updates/hub_updates_store.ts';
import { createUpdatesModule, readUpdatesConfig, type UpdatesStatus } from '../../src/updates/updates_module.ts';

// Tilez Hub's updates (hub-updates.md HU-7 to HU-9): its store, the download from Tilez Cloud, and the
// admin page's routes. The launcher (HU-6, HU-8) is checked with a built image: its worklog.

/** The version the hub runs: the image's, of the same x.y.z as the test releases. */
const RUNNING = '1.0.4.11145+abcdef1';
const sha256 = (bytes: Uint8Array) : string => createHash('sha256').update(bytes).digest('hex');

/** Tilez Cloud's answers, as a fetch: the newest release offered, and its files by hash. */
function cloud(offered: MadeHubRelease | undefined, options: { newImage?: boolean } = {}) : { fetch: typeof globalThis.fetch; downloaded: string[] } {
    const downloaded: string[] = [];
    const files = new Map(offered ? [...offered.files.values()].map((bytes) => [sha256(bytes), bytes] as const) : []);
    const fetch = (async (input: URL | string) => {
        const url = new URL(String(input));

        if (url.pathname === '/api/hub/latest') {
            const build = Number(url.searchParams.get('build'));
            const body = {
                ...(offered && offered.parsed.build > build ? { release: { build: offered.parsed.build, version: offered.parsed.version, manifest: offered.manifest.toString('base64'), signature: offered.signature } } : {}),
                ...(options.newImage ? { newImage: true } : {}),
            };

            return new Response(JSON.stringify(body), { status: 200 });
        }

        const hash = url.pathname.slice('/api/app/files/'.length);
        const bytes = files.get(hash);

        downloaded.push(hash);

        return bytes ? new Response(new Uint8Array(bytes), { status: 200 }) : new Response('{}', { status: 404 });
    }) as typeof globalThis.fetch;

    return { fetch, downloaded };
}

describe('a hub\'s updates', () => {
    let root: string;
    let imageDir: string;
    let imageWebRoot: string;
    let store: HubUpdatesStore;
    let signer: HubKeyPair;

    beforeEach(async () => {
        root = await mkdtemp(path.join(os.tmpdir(), 'casa-hub-updates-'));
        imageDir = path.join(root, 'image');
        imageWebRoot = path.join(imageDir, 'www');
        signer = hubKeyPair();

        // The image: build 5, whose app file the release keeps (copied, not downloaded).
        const image = makeHubRelease(5, signer.privateKey);

        mkdirSync(path.join(imageWebRoot, 'assets'), { recursive: true });

        for (const [filePath, bytes] of image.files) {
            const target = filePath.startsWith('server/') ? path.join(imageDir, filePath.slice('server/'.length)) : path.join(imageWebRoot, filePath.slice('www/'.length));

            writeFileSync(target, bytes);
        }

        writeFileSync(path.join(imageDir, 'hub-manifest.json'), image.manifest);
        store = createHubUpdatesStore(path.join(root, 'data'), imageDir, imageWebRoot, '1.0.4.11131+image');
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it('knows the image\'s own release from its manifest', () => {
        expect(store.image()).toMatchObject({ build: 5, version: '1.0.4.11145+abcdef1' });
        expect(store.state()).toEqual({ bad: [], channel: 'stable' });
    });

    it('keeps a kept release\'s early ends across restarts, and drops a count it cannot read (HU-8)', () => {
        store.update((state) => ({ ...state, active: 12, earlyEnds: { build: 12, count: 2 } }));

        expect(createHubUpdatesStore(path.join(root, 'data'), imageDir, imageWebRoot, '1.0.4.11131+image').state().earlyEnds).toEqual({ build: 12, count: 2 });

        writeFileSync(path.join(root, 'data', 'updates', 'state.json'), JSON.stringify({ bad: [], channel: 'stable', active: 12, earlyEnds: { build: 12, count: 'two' } }));

        expect(store.state()).toEqual({ bad: [], channel: 'stable', active: 12 });
    });

    it('takes no release of an older version, whatever its build: an image built without its number has build 0 (#48)', async () => {
        const updater = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 0, runningVersion: '1.0.5.11131', keys: [signer.publicKey], fetch: cloud(makeHubRelease(10, signer.privateKey)).fetch });

        await updater.check();

        expect(store.state().ready).toBeUndefined();
        expect(store.state().error).toBeUndefined();
    });

    it('takes no release of the same x.y.z from an earlier day where its own build is not known (#48, the owner, 2026-11-22)', async () => {
        // The fixture's build 10 is 1.0.4.11140; the image runs 1.0.4.11145, built without its number.
        const updater = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 0, runningVersion: '1.0.4.11145', keys: [signer.publicKey], fetch: cloud(makeHubRelease(10, signer.privateKey)).fetch });

        await updater.check();

        expect(store.state().ready).toBeUndefined();
        expect(store.state().error).toBeUndefined();
    });

    it('downloads a newer release, copying the files it has, and keeps it ready (HU-7)', async () => {
        const offered = makeHubRelease(10, signer.privateKey, { chunk: 'new in 10' });
        const { fetch, downloaded } = cloud(offered);
        const updater = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 5, runningVersion: RUNNING, keys: [signer.publicKey], fetch });

        await updater.check();

        expect(store.state()).toMatchObject({ ready: 10, channel: 'stable' });
        expect(store.state().error).toBeUndefined();
        // Only what changed is downloaded (the chunk, and index.html, which names its build); the app's
        // script and the server's main, the same as the image's, were copied.
        expect(downloaded.sort()).toEqual([sha256(Buffer.from('new in 10')), sha256(offered.files.get('www/index.html')!)].sort());
        expect(downloaded).not.toContain(sha256(offered.files.get('www/assets/index-abc.js')!));
        expect(readFileSync(path.join(store.releaseDir(10), 'www', 'index.html'), 'utf8')).toContain('Tilez 10');
        expect(store.manifestOf(10)?.notes.hub[0]?.items).toEqual(['**New:** build 10.']);
        expect(existsSync(`${store.releaseDir(10)}.partial`)).toBe(false);
    });

    it('takes nothing signed with another key, nothing marked bad, and says when a new image is needed', async () => {
        const stranger = makeHubRelease(10, hubKeyPair().privateKey);
        const first = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 5, runningVersion: RUNNING, keys: [signer.publicKey], fetch: cloud(stranger).fetch });

        await first.check();

        expect(store.state().ready).toBeUndefined();
        expect(store.state().error).toMatch(/not signed/);

        store.update((state) => ({ ...state, bad: [11] }));

        const bad = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 5, runningVersion: RUNNING, keys: [signer.publicKey], fetch: cloud(makeHubRelease(11, signer.privateKey), { newImage: true }).fetch });

        await bad.check();

        expect(store.state()).toMatchObject({ newImage: true });
        expect(store.state().ready).toBeUndefined();
        expect(store.state().error).toBeUndefined();
    });

    describe('on the admin page (HU-8, HU-9)', () => {
        let casa: TestService;
        let switched: number;

        beforeEach(async () => {
            switched = 0;
            casa = await startTestService({
                modules: () => [createUpdatesModule({
                    store,
                    config: readUpdatesConfig({ CASA_UPDATES: 'off' }),
                    version: '1.0.4.11145+abcdef1',
                    runningBuild: 5,
                    runningSource: 'image',
                    imageLevel: 1,
                    switchServer: () => {
                        switched++;
                    },
                    log: () => undefined,
                })],
            });
        });

        afterEach(async () => {
            await casa.close();
        });

        it('shows what runs and what is ready, and installs it through the launcher, on trial', async () => {
            const token = await casa.pairBrowser();
            const offered = makeHubRelease(10, signer.privateKey);
            const updater = createHubUpdater({ store, server: 'https://cloud.test', imageLevel: 1, runningBuild: 5, runningVersion: RUNNING, keys: [signer.publicKey], fetch: cloud(offered).fetch });

            await updater.check();

            const status = JSON.parse((await casa.request('/api/hub/updates', { token })).body) as UpdatesStatus;

            expect(status).toMatchObject({ enabled: false, canSwitch: true, running: { build: 5, source: 'image' }, image: { build: 5, level: 1 }, ready: { build: 10 }, channel: 'stable' });

            const installed = await casa.request('/api/hub/updates/install', { method: 'POST', token, origin: casa.origin });

            expect(installed.status).toBe(202);
            await new Promise((resolve) => setTimeout(resolve, 400));
            expect(switched).toBe(1);
            expect(store.state()).toMatchObject({ active: 10, trial: 10 });
            expect(store.state().ready).toBeUndefined();
            // Nothing more to install.
            expect((await casa.request('/api/hub/updates/install', { method: 'POST', token, origin: casa.origin })).status).toBe(409);
        });

        it('goes back to the image\'s version, and sets the channel', async () => {
            const token = await casa.pairBrowser();

            expect((await casa.request('/api/hub/updates/image', { method: 'POST', token, origin: casa.origin })).status).toBe(409);

            store.update((state) => ({ ...state, active: 10 }));

            expect((await casa.request('/api/hub/updates/image', { method: 'POST', token, origin: casa.origin })).status).toBe(202);
            expect(store.state()).toMatchObject({ previous: 10 });
            expect(store.state().active).toBeUndefined();

            const channel = await casa.request('/api/hub/updates/channel', { method: 'PUT', token, origin: casa.origin, body: { channel: 'test' } });

            expect(JSON.parse(channel.body)).toMatchObject({ channel: 'test' });
            expect((await casa.request('/api/hub/updates/channel', { method: 'PUT', token, origin: casa.origin, body: { channel: 'beta' } })).status).toBe(400);
        });
    });
});

describe('the updates\' settings', () => {
    it('are on, from Tilez Cloud, unless set otherwise', () => {
        expect(readUpdatesConfig({})).toEqual({ enabled: true, server: 'https://cloud.tilezapp.com', developmentKey: false });
        expect(readUpdatesConfig({ CASA_UPDATES: 'off', CASA_CLOUD_URL: 'http://localhost:8181' })).toMatchObject({ enabled: false, server: 'http://localhost:8181' });
        expect(() => readUpdatesConfig({ CASA_UPDATES: 'maybe' })).toThrow('CASA_UPDATES');
        expect(() => readUpdatesConfig({ CASA_CLOUD_URL: 'cloud.tilezapp.com' })).toThrow('CASA_CLOUD_URL');
    });
});

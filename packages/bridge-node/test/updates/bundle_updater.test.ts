import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBundleStore } from '../../src/updates/bundle_store.ts';
import { createBundleUpdater } from '../../src/updates/bundle_updater.ts';

// A shell's bundles and its updater (app-updates AU-21 to AU-26), against a stand-in tilez-cloud.

const sha256 = (bytes: Uint8Array) : string => createHash('sha256').update(bytes).digest('hex');

interface Release {
    build: number;
    bridgeLevel?: number;
    files: Record<string, string>;
}

function manifestOf({ build, bridgeLevel = 1, files }: Release) : Buffer {
    return Buffer.from(JSON.stringify({
        format: 1,
        version: `0.27.${build}`,
        build,
        bridgeLevel,
        schemaVersion: 4,
        created: '2026-11-03T12:00:00Z',
        entry: 'index.html',
        files: Object.entries(files).map(([filePath, text]) => ({ path: filePath, size: Buffer.byteLength(text), sha256: sha256(Buffer.from(text)) })),
    }));
}

/** tilez-cloud as the updater sees it: the release it answers, its files, and what was asked. */
function standIn(privateKey: KeyObject) {
    const files = new Map<string, Buffer>();
    let release: Release | undefined;
    let signer = privateKey;
    const asked: string[] = [];

    const fetch = (async (url: URL | string) => {
        const { pathname, searchParams } = new URL(url);
        asked.push(`${pathname}${searchParams.size > 0 ? `?${searchParams}` : ''}`);
        if (pathname === '/api/app/latest') {
            if (!release || release.build <= Number(searchParams.get('build'))) {
                return Response.json({});
            }
            const manifest = manifestOf(release);

            return Response.json({ release: { build: release.build, version: `0.27.${release.build}`, manifest: manifest.toString('base64'), signature: sign('sha256', manifest, signer).toString('base64') } });
        }

        const file = files.get(pathname.slice('/api/app/files/'.length));

        return file ? new Response(file) : new Response('', { status: 404 });
    }) as typeof globalThis.fetch;

    return {
        fetch,
        asked,
        publish(next: Release, { tamper = false } = {}) {
            release = next;
            for (const text of Object.values(next.files)) {
                files.set(sha256(Buffer.from(text)), Buffer.from(tamper ? `${text}!` : text));
            }
        },
        signWith(key: KeyObject) {
            signer = key;
        },
    };
}

describe('bundle updater', () => {
    let dir = '';
    let builtIn = '';
    let root = '';
    let key: KeyObject;
    let publicKey = '';

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), 'casa-bundles-'));
        builtIn = path.join(dir, 'www');
        root = path.join(dir, 'bundles');
        mkdirSync(path.join(builtIn, 'assets'), { recursive: true });
        const shipped: Release = { build: 100, files: { 'index.html': 'built in', 'assets/icons.js': 'icons' } };
        for (const [filePath, text] of Object.entries(shipped.files)) {
            writeFileSync(path.join(builtIn, filePath), text);
        }
        writeFileSync(path.join(builtIn, 'manifest.json'), manifestOf(shipped));
        ({ privateKey: key } = generateKeyPairSync('ec', { namedCurve: 'P-256' }));
        publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const setUp = () => {
        const cloud = standIn(key);
        const store = createBundleStore(root, builtIn);
        const updater = createBundleUpdater({ store, server: 'https://tilez-cloud.test', shell: 'electron', bridgeLevel: 1, keys: [publicKey], fetch: cloud.fetch, now: () => new Date('2026-11-04T08:00:00Z') });

        return { cloud, store, updater };
    };

    it('gives up a check that tilez-cloud does not answer, saying so, and gives the request a time limit (2026-11-10)', async () => {
        const store = createBundleStore(root, builtIn);
        let signal: AbortSignal | undefined;
        // A server that never answers: the request ends only when its time limit aborts it.
        const silent = ((_url: URL, init?: RequestInit) => {
            signal = init?.signal ?? undefined;
            return Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
        }) as typeof globalThis.fetch;
        const updater = createBundleUpdater({ store, server: 'https://tilez-cloud.test', shell: 'electron', bridgeLevel: 1, keys: [publicKey], fetch: silent });
        await updater.check();

        expect(signal).toBeInstanceOf(AbortSignal);
        expect(store.status(true)).toMatchObject({ error: 'tilez-cloud did not answer within 20 seconds' });
        expect(store.webRoot()).toBe(builtIn);
    });

    it('serves the built-in bundle until a release is taken', async () => {
        const { cloud, store, updater } = setUp();
        await updater.check();

        expect(cloud.asked).toEqual(['/api/app/latest?channel=stable&bridgeLevel=1&build=100&shell=electron']);
        expect(store.webRoot()).toBe(builtIn);
        expect(store.status(true)).toEqual({ enabled: true, active: { build: 100, version: '0.27.100', source: 'built-in' }, channel: 'stable', lastCheck: '2026-11-04T08:00:00.000Z' });
    });

    it('downloads only the files it does not have, and keeps the release pending until the next load', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, files: { 'index.html': 'new', 'assets/icons.js': 'icons', 'assets/app.js': 'app' } });
        await updater.check();

        expect(cloud.asked.filter((asked) => asked.startsWith('/api/app/files/'))).toHaveLength(2);
        expect(store.status(true).pending).toEqual({ build: 101, version: '0.27.101' });
        expect(store.webRoot()).toBe(builtIn);

        expect(store.load()).toEqual({ trial: true });
        expect(store.webRoot()).toBe(path.join(root, '101'));
        expect(readFileSync(path.join(store.webRoot(), 'assets', 'icons.js'), 'utf8')).toBe('icons');
        expect(store.status(true).active).toEqual({ build: 101, version: '0.27.101', source: 'downloaded' });

        store.confirm();
        expect(store.load()).toEqual({ trial: false });
    });

    it('goes back from a release that does not start, and never takes it again', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, files: { 'index.html': 'broken' } });
        await updater.check();
        store.load();

        expect(store.goBack()).toBe(true);
        expect(store.webRoot()).toBe(builtIn);
        expect(existsSync(path.join(root, '101'))).toBe(false);

        await updater.check();
        expect(store.status(true).pending).toBeUndefined();
    });

    it('goes back by itself when the page is loaded again and again without starting', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, files: { 'index.html': 'crashes' } });
        await updater.check();

        for (let load = 0; load < 3; load++) {
            expect(store.load()).toEqual({ trial: true });
        }
        expect(store.load()).toEqual({ trial: false });
        expect(store.webRoot()).toBe(builtIn);
        expect(store.isBad(101)).toBe(true);
    });

    it('refuses a release signed with another key, or whose files are not what it names', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, files: { 'index.html': 'new' } });
        cloud.signWith(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey);
        await updater.check();
        expect(store.status(true)).toMatchObject({ error: 'release 101 is not signed with a key this app takes' });

        cloud.signWith(key);
        cloud.publish({ build: 102, files: { 'index.html': 'newer' } }, { tamper: true });
        await updater.check();
        expect(store.status(true)).toMatchObject({ error: 'release 102: index.html is not the file its manifest names' });
        expect(store.status(true).pending).toBeUndefined();
        expect(readdirSync(root).filter((name) => name !== 'state.json')).toEqual(['102.partial']);

        // The next check that works says nothing failed, and the unfinished folder goes when the next release is in.
        cloud.publish({ build: 103, files: { 'index.html': 'fixed' } });
        await updater.check();
        expect(store.status(true).error).toBeUndefined();
        expect(readdirSync(root).sort()).toEqual(['103', 'state.json']);
    });

    it('does not take a release for a newer bridge', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, bridgeLevel: 2, files: { 'index.html': 'needs level 2' } });
        await updater.check();

        expect(store.status(true).pending).toBeUndefined();
    });

    it('drops downloaded releases a newer built-in bundle replaces (a store update)', async () => {
        const { cloud, store, updater } = setUp();
        cloud.publish({ build: 101, files: { 'index.html': 'new' } });
        await updater.check();
        store.load();
        store.confirm();

        writeFileSync(path.join(builtIn, 'manifest.json'), manifestOf({ build: 105, files: { 'index.html': 'built in', 'assets/icons.js': 'icons' } }));
        const after = createBundleStore(root, builtIn);
        after.load();

        expect(after.webRoot()).toBe(builtIn);
        expect(after.active().build).toBe(105);
        expect(existsSync(path.join(root, '101'))).toBe(false);
    });

    it('keeps the channel asked for', async () => {
        const { cloud, store, updater } = setUp();
        store.setChannel('test');
        await updater.check();

        expect(cloud.asked[0]).toContain('channel=test');
        expect(createBundleStore(root, builtIn).channel()).toBe('test');
    });
});

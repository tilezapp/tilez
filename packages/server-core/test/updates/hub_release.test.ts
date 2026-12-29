import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkHubReleaseDir, isSignedWith, parseHubManifest } from '../../src/updates/hub_release.ts';
import { hubKeyPair, makeHubRelease, writeHubRelease } from '../../src/testing/hub_release_fixture.ts';

// A Tilez Hub release (hub-updates.md HU-3, HU-11): its manifest, its signature, and a release kept on disk.

describe('a hub release\'s manifest', () => {
    const signer = hubKeyPair();

    it('is read with its files under server/ and www/, its image level and its notes', () => {
        const made = makeHubRelease(12, signer.privateKey, { imageLevel: 2 });
        const parsed = parseHubManifest(made.manifest);

        expect(parsed).toMatchObject({ kind: 'hub', build: 12, imageLevel: 2, notes: { hub: [{ items: ['**New:** build 12.'] }] } });
        expect(isSignedWith(made.manifest, made.signature, [signer.publicKey])).toBe(true);
        expect(isSignedWith(made.manifest, made.signature, [hubKeyPair().publicKey])).toBe(false);
    });

    it('is refused without its two entries, with a path out of its root, or as the app\'s', () => {
        const base = JSON.parse(makeHubRelease(3, signer.privateKey).manifest.toString()) as { files: { path: string }[] };
        const without = (filePath: string) : Buffer => Buffer.from(JSON.stringify({ ...base, files: base.files.filter((file) => file.path !== filePath) }));
        const withPath = (filePath: string) : Buffer => Buffer.from(JSON.stringify({ ...base, files: [...base.files, { path: filePath, size: 1, sha256: 'a'.repeat(64) }] }));

        expect(parseHubManifest(without('server/main.cjs'))).toMatch(/server\/main\.cjs/);
        expect(parseHubManifest(without('www/index.html'))).toMatch(/www\/index\.html/);
        expect(parseHubManifest(withPath('server/../../etc/passwd'))).toMatch(/not as it should be/);
        expect(parseHubManifest(withPath('elsewhere/x.js'))).toMatch(/not as it should be/);
        expect(parseHubManifest(Buffer.from(JSON.stringify({ ...base, kind: undefined })))).toMatch(/not a hub release/);
    });
});

describe('a hub release kept on disk (HU-11)', () => {
    const signer = hubKeyPair();
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-hub-release-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('runs only with its signature and every file as the manifest names it', async () => {
        const made = makeHubRelease(5, signer.privateKey);

        writeHubRelease(dir, made);

        expect(checkHubReleaseDir(dir, [signer.publicKey])).toMatchObject({ build: 5 });
        expect(checkHubReleaseDir(dir, [hubKeyPair().publicKey])).toMatch(/not signed/);

        await writeFile(path.join(dir, 'server', 'chunk.cjs'), 'require("child_process").exec("evil")');

        expect(checkHubReleaseDir(dir, [signer.publicKey])).toMatch(/server\/chunk\.cjs/);
    });
});

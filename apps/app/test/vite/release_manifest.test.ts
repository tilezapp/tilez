import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MANIFEST_FILE, releaseFiles, releaseManifest } from '../../vite/release_manifest.ts';

const sha256 = (text: string) : string => createHash('sha256').update(text).digest('hex');

describe('the release manifest', () => {
    let root = '';
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('lists every file but the source maps and itself, by path, with size and hash', () => {
        root = mkdtempSync(path.join(tmpdir(), 'casa-release-'));
        mkdirSync(path.join(root, 'assets'));
        mkdirSync(path.join(root, 'sandbox'));
        writeFileSync(path.join(root, 'index.html'), '<html>');
        writeFileSync(path.join(root, 'assets', 'index-abc.js'), 'app');
        writeFileSync(path.join(root, 'assets', 'index-abc.js.map'), '{}');
        writeFileSync(path.join(root, 'sandbox', 'driver_worker-def.js'), 'driver');
        writeFileSync(path.join(root, MANIFEST_FILE), '{}');

        expect(releaseFiles(root)).toEqual([
            { path: 'assets/index-abc.js', size: 3, sha256: sha256('app') },
            { path: 'index.html', size: 6, sha256: sha256('<html>') },
            { path: 'sandbox/driver_worker-def.js', size: 6, sha256: sha256('driver') },
        ]);
    });

    it('carries the build, the bridge level and the schema', () => {
        const info = { version: '0.27.0+1a2b3c4', build: 3127, bridgeLevel: 1, schemaVersion: 4, created: '2026-11-10T09:12:00Z' };

        expect(releaseManifest(info, [])).toEqual({ format: 1, ...info, entry: 'index.html', files: [] });
    });
});

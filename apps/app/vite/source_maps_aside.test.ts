import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { moveSourceMaps } from './source_maps_aside.ts';

// The source maps leave the build's output (the owner, 2026-11-06).

let folder = '';

afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
});

describe('moveSourceMaps', () => {
    it('moves every map, in sub-folders too, and leaves the rest', () => {
        folder = mkdtempSync(path.join(tmpdir(), 'casa-maps-'));
        const dist = path.join(folder, 'dist');
        const aside = path.join(folder, 'dist-maps');

        mkdirSync(path.join(dist, 'assets'), { recursive: true });
        mkdirSync(path.join(dist, 'sandbox'), { recursive: true });
        writeFileSync(path.join(dist, 'index.html'), '<html></html>');
        writeFileSync(path.join(dist, 'assets', 'index-a.js'), 'code');
        writeFileSync(path.join(dist, 'assets', 'index-a.js.map'), 'map');
        writeFileSync(path.join(dist, 'sandbox', 'driver_worker-b.js.map'), 'worker map');
        // A map from an older build is gone, not kept beside the new ones.
        mkdirSync(aside);
        writeFileSync(path.join(aside, 'old.js.map'), 'old');

        expect(moveSourceMaps(dist, aside)).toBe(2);
        expect(existsSync(path.join(dist, 'assets', 'index-a.js.map'))).toBe(false);
        expect(existsSync(path.join(dist, 'sandbox', 'driver_worker-b.js.map'))).toBe(false);
        expect(readFileSync(path.join(dist, 'assets', 'index-a.js'), 'utf8')).toBe('code');
        expect(readFileSync(path.join(aside, 'assets', 'index-a.js.map'), 'utf8')).toBe('map');
        expect(readFileSync(path.join(aside, 'sandbox', 'driver_worker-b.js.map'), 'utf8')).toBe('worker map');
        expect(existsSync(path.join(aside, 'old.js.map'))).toBe(false);
    });
});

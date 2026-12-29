import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { BRIDGE_LEVEL } from '../../packages/bridge/src/level.ts';
import { SCHEMA_VERSION } from '../../packages/model/src/dashboard.ts';
import { buildNumber } from './vite/build_number.ts';
import { cloudPagesPlugin } from './vite/cloud_pages.ts';
import { iconSetPlugin, proIconsFolder } from './vite/icon_set.ts';
import { releaseManifestPlugin } from './vite/release_manifest.ts';
import { sourceMapsAsidePlugin } from './vite/source_maps_aside.ts';

/** The commit built: CI's, else the working copy's (none in a build without git). */
function buildCommit() : string {
    const given = process.env.CASA_BUILD_COMMIT ?? process.env.GITHUB_SHA;
    if (given) {
        return given.slice(0, 7);
    }

    try {
        return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '';
    }
}

function git(...args: string[]) : string | undefined {
    try {
        return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return undefined;
    }
}

// The app's version, one for every shell (docs/android-release.md), with the commit: `0.1.0+4955ef3`.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const commit = buildCommit();
const fullVersion = commit ? `${version}+${commit}` : version;
const build = buildNumber({ given: process.env.CASA_BUILD, isOfficial: proIconsFolder(process.env.CASA_ICONS) !== undefined, git });

export default defineConfig({
    plugins: [
        react(),
        iconSetPlugin(),
        cloudPagesPlugin(),
        releaseManifestPlugin({
            version: fullVersion,
            build,
            bridgeLevel: BRIDGE_LEVEL,
            schemaVersion: SCHEMA_VERSION,
            created: git('log', '-1', '--format=%cI') ?? new Date().toISOString(),
        }),
        // The maps go to apps/app/dist-maps, never shipped (vite/source_maps_aside.ts).
        sourceMapsAsidePlugin('dist-maps'),
    ],
    define: { __CASA_VERSION__: JSON.stringify(fullVersion), __CASA_BUILD__: JSON.stringify(build) },
    // Relative asset URLs: the bundle is served from a custom scheme (Electron, iOS) or an
    // asset origin with a path prefix (Android), never from the domain root.
    base: './',
    server: {
        // `localhost` resolves to ::1 on Windows, but `adb reverse` (Android debugging) connects to
        // 127.0.0.1. Bind IPv4 loopback so the emulator can reach the dev server.
        host: '127.0.0.1',
    },
    build: {
        target: 'es2023',
        // Built, but not referenced from the scripts, and moved out of dist (sourceMapsAsidePlugin).
        sourcemap: 'hidden',
    },
    worker: {
        format: 'es',
        rolldownOptions: {
            // The driver Worker goes under /sandbox/, which the shells serve with `connect-src 'none'`:
            // a driver reaches the network only through the page and the bridge. Other Workers
            // (the video pipeline) stay where they were.
            output: {
                entryFileNames: (chunk) => (chunk.name.startsWith('driver_worker') ? 'sandbox/[name]-[hash].js' : 'assets/[name]-[hash].js'),
            },
        },
    },
});

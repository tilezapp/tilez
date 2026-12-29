import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'rolldown';
import { importGlobPlugin } from 'rolldown/experimental';

/** The commit built: CI's, else the working copy's (none in a build without git); as apps/app/vite.config.ts. */
function buildCommit() {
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

// The server's version is the app's, which it is built and deployed with (@tilez/server-core's service/version.ts).
const { version } = JSON.parse(readFileSync(new URL('../app/package.json', import.meta.url), 'utf8'));
// What a hub release needs of the image (docs/specs/hub-updates.md HU-4), built into the launcher and the server.
const { imageLevel } = JSON.parse(readFileSync(new URL('./image-level.json', import.meta.url), 'utf8'));
const commit = buildCommit();

// The service, its command line, the image's launcher (hub-updates HU-6) and the logger's driver thread, each bundled into one
// CommonJS file with everything it uses (the workspace packages are TypeScript source), so the Docker
// image needs no node_modules.
export default defineConfig({
    // The logger's drivers run in worker threads of their own file (src/logging/driver_threads.ts).
    input: { main: 'src/main.ts', cli: 'src/cli.ts', launcher: 'src/launcher.ts', 'driver-worker': 'src/logging/driver_worker.ts' },
    platform: 'node',
    // `import.meta.glob`, with which @tilez/model finds its style files (style-templates spec SY-5), as Vite does for the app.
    plugins: [importGlobPlugin()],
    // ws loads these native speed-ups when they are installed; it works without them.
    external: ['bufferutil', 'utf-8-validate'],
    transform: { define: { __CASA_VERSION__: JSON.stringify(commit ? `${version}+${commit}` : version), __CASA_IMAGE_LEVEL__: JSON.stringify(imageLevel) } },
    output: {
        dir: 'dist',
        format: 'cjs',
        entryFileNames: '[name].cjs',
        chunkFileNames: '[name]-[hash].cjs',
        sourcemap: true,
    },
});

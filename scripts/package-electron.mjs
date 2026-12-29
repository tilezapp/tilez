// Packages the Electron shell for Windows as a folder with Tilez.exe, and optionally copies it.
// Usage: node scripts/package-electron.mjs [--copy-to C:/Tools/Tilez]
//   Run after `pnpm build:web` and `pnpm build:electron` (`pnpm package:windows` does all three).
//
// No packager: it takes the Electron runtime already installed for development (node_modules), so
// nothing is downloaded. The result is apps/electron/out/Tilez-win32-x64:
//   Tilez.exe (electron.exe renamed), the runtime's files,
//   resources/app (package.json and the bundled dist/), resources/www (the web app, apps/app/dist).
// The main process finds the web app in resources/www when it runs packaged (src/main.ts).
// It uses the same storage as `pnpm dev:electron`: src/main.ts names the folder, not the package. Its
// version is the app's, one for every shell: apps/app/package.json.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronDir = join(root, 'apps', 'electron');
const webDist = join(root, 'apps', 'app', 'dist');
const shellDist = join(electronDir, 'dist');
const out = join(electronDir, 'out', 'Tilez-win32-x64');
const { version } = JSON.parse(readFileSync(join(root, 'apps', 'app', 'package.json'), 'utf8'));
/** Left in a folder this script filled, so that it may empty it the next time. */
const MARKER = '.casa-package';

function fail(message) {
    console.error(`package-electron: ${message}`);
    process.exit(1);
}

const args = process.argv.slice(2);
const copyIndex = args.indexOf('--copy-to');
const copyTo = copyIndex >= 0 ? args[copyIndex + 1] : undefined;
if (copyIndex >= 0 && !copyTo) {
    fail('--copy-to needs a folder');
}

if (process.platform !== 'win32') {
    fail('this packages the Windows app; run it on Windows');
}
if (!existsSync(join(webDist, 'index.html'))) {
    fail('no web app in apps/app/dist: run pnpm build:web first');
}
if (!existsSync(join(shellDist, 'main.js'))) {
    fail('no shell in apps/electron/dist: run pnpm build:electron first');
}

// The runtime: the electron package's binary, next to its files.
const electronExe = createRequire(join(electronDir, 'package.json'))('electron');
const runtime = dirname(electronExe);

rmSync(out, { recursive: true, force: true });
mkdirSync(dirname(out), { recursive: true });
cpSync(runtime, out, { recursive: true });
renameSync(join(out, 'electron.exe'), join(out, 'Tilez.exe'));
// The runtime's own sample app, which would run instead of Tilez's.
rmSync(join(out, 'resources', 'default_app.asar'), { force: true });

const app = join(out, 'resources', 'app');
mkdirSync(app, { recursive: true });
cpSync(shellDist, join(app, 'dist'), { recursive: true, filter: (source) => !source.endsWith('.map') });
writeFileSync(join(app, 'package.json'), `${JSON.stringify({ name: '@tilez/electron', version, main: 'dist/main.js' }, null, 2)}\n`);
cpSync(webDist, join(out, 'resources', 'www'), { recursive: true });
writeFileSync(join(out, MARKER), 'Made by scripts/package-electron.mjs; the folder is replaced on the next run.\n');
console.log(`packaged: ${out} (version ${version})`);

if (copyTo) {
    const target = resolve(copyTo);
    if (existsSync(target)) {
        const entries = readdirSync(target);
        if (entries.length > 0 && !entries.includes(MARKER)) {
            fail(`${target} holds other files; empty it, or choose another folder (nothing was copied)`);
        }

        try {
            rmSync(target, { recursive: true, force: true });
        } catch (error) {
            fail(`cannot replace ${target}: ${error.message}. Is Tilez running from there? Close it and run this again`);
        }
    }

    cpSync(out, target, { recursive: true });
    console.log(`copied to: ${target} (run ${join(target, 'Tilez.exe')})`);
}

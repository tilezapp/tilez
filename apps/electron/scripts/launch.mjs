// Starts the built shell. Usage: node scripts/launch.mjs [--dev] [electron arguments]
// --dev loads the Vite dev server (CASA_DEV_URL) instead of the built bundle. Where nothing answers
// there and it is on this computer, it starts the app's dev server first, and stops it with the shell
// (without one, the window stayed black).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electronPath = require('electron'); // the electron package exports the binary path
const appDir = fileURLToPath(new URL('..', import.meta.url));
const webAppDir = fileURLToPath(new URL('../../app/', import.meta.url));

const env = { ...process.env };
// Some hosts (VS Code terminals) set this; with it Electron runs as plain Node and `app` is undefined.
delete env.ELECTRON_RUN_AS_NODE;

const isDev = process.argv.includes('--dev');
if (isDev) {
    env.CASA_DEV_URL ??= 'http://localhost:5173/';
}

/** Whether something answers at `url`. */
async function answers(url) {
    try {
        await fetch(url, { signal: AbortSignal.timeout(2000) });

        return true;
    } catch {
        return false;
    }
}

/** The app's Vite dev server on the port of `url`, ready once it answers there. */
async function startDevServer(url) {
    const vitePackage = createRequire(path.join(webAppDir, 'package.json')).resolve('vite/package.json');
    const viteBin = path.join(path.dirname(vitePackage), 'bin', 'vite.js');
    const port = new URL(url).port || '80';
    const server = spawn(process.execPath, [viteBin, '--port', port, '--strictPort'], { cwd: webAppDir, stdio: 'inherit' });

    console.log(`No dev server at ${url}: starting the app's (apps/app) …`);

    const deadline = Date.now() + 60_000;
    while (!(await answers(url))) {
        if (server.exitCode !== null || Date.now() > deadline) {
            server.kill();
            throw new Error(`The app's dev server did not start at ${url}.`);
        }

        await new Promise((resolve) => setTimeout(resolve, 300));
    }

    return server;
}

let devServer;
if (isDev && !(await answers(env.CASA_DEV_URL))) {
    const { hostname } = new URL(env.CASA_DEV_URL);
    if (hostname !== 'localhost' && hostname !== '127.0.0.1') {
        console.error(`Nothing answers at ${env.CASA_DEV_URL}; start its dev server first.`);
        process.exit(1);
    }

    devServer = await startDevServer(env.CASA_DEV_URL);
}

// Other arguments go to Electron, e.g. --remote-debugging-port=9222 for scripts/spike-report.mjs.
const electronArgs = process.argv.slice(2).filter((arg) => arg !== '--dev');
const child = spawn(electronPath, [...electronArgs, appDir], { stdio: 'inherit', env });
child.on('exit', (code) => {
    devServer?.kill();
    process.exit(code ?? 0);
});

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Cdp } from './cdp.ts';

// Chromium for the displays' pages (docs/specs/displays.md DY-23): headless, at the displays' scale
// (`--force-device-scale-factor`, so that its screencast has their pixels: DY-20), with a profile of
// its own in the hub's data folder, made anew at each start. One browser for all the displays; each
// page in a context of its own, with its own cookies.

/** Where Chromium or Chrome usually is, when `CASA_CHROMIUM` does not say. */
const CANDIDATES = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** How long Chromium has to open its DevTools port. */
const START_WITHIN_MS = 20_000;
/** How long to wait for the last it said, once it is killed: a process it left may still hold its output. */
const LAST_WORDS_MS = 1_000;
/** How long it has to stop before it is killed. */
const STOP_WITHIN_MS = 5_000;

export interface ChromiumConfig {
    /** The browser to run: `CASA_CHROMIUM`, else one of the usual places; none, and displays get no page. */
    executable: string | undefined;
    /**
     * Its sandbox (DY-27), `CASA_CHROMIUM_SANDBOX`: used where the machine gives it one, else done
     * without (`auto`), as in a container with Docker's own settings; `on` needs it, `off` never tries.
     */
    sandbox: 'auto' | 'on' | 'off';
}

export function readChromiumConfig(env: Readonly<Record<string, string | undefined>>) : ChromiumConfig {
    return {
        executable: env.CASA_CHROMIUM || CANDIDATES.find((candidate) => existsSync(candidate)),
        sandbox: env.CASA_CHROMIUM_SANDBOX === 'on' || env.CASA_CHROMIUM_SANDBOX === 'off' ? env.CASA_CHROMIUM_SANDBOX : 'auto',
    };
}

export interface Chromium {
    readonly cdp: Cdp;
    /** Resolves when the browser is gone, stopped or not. */
    exited() : Promise<void>;
    stop() : Promise<void>;
}

export interface LaunchOptions {
    config: ChromiumConfig;
    /** The displays' scale, the same for every page of this browser. */
    scale: number;
    /** Its profile, made anew. */
    profileDir: string;
    log: (message: string) => void;
}

/** What Chromium says as it stops for want of a sandbox: no user namespaces, or a helper it cannot use. */
const NO_SANDBOX = /No usable sandbox|SUID sandbox helper|Failed to move to new namespace/;

/** Chromium stopped because the machine gives it no sandbox. */
class NoSandboxError extends Error {}

export async function launchChromium({ config, scale, profileDir, log }: LaunchOptions) : Promise<Chromium> {
    const { executable, sandbox } = config;

    if (executable === undefined) {
        throw new Error('no Chromium: set CASA_CHROMIUM');
    }

    if (sandbox === 'off') {
        return start(executable, scale, profileDir, false);
    }

    try {
        return await start(executable, scale, profileDir, true);
    } catch (error) {
        if (sandbox === 'on' || !(error instanceof NoSandboxError)) {
            throw error;
        }

        log('displays: this machine gives Chromium no sandbox, so it runs without one (CASA_CHROMIUM_SANDBOX in the README)');

        return start(executable, scale, profileDir, false);
    }
}

async function start(executable: string, scale: number, profileDir: string, hasSandbox: boolean) : Promise<Chromium> {
    rmSync(profileDir, { recursive: true, force: true });
    mkdirSync(profileDir, { recursive: true });

    const child = spawn(executable, [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        `--force-device-scale-factor=${scale}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--hide-scrollbars',
        '--mute-audio',
        ...(hasSandbox ? [] : ['--no-sandbox']),
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const exited = new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        // It did not start at all: no such program, or not allowed.
        child.once('error', () => resolve());
    });
    // Later than `exit`: all it said has been read by then.
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    let errors = '';
    let lacksSandbox = false;

    child.once('error', (error) => {
        errors += error.message;
    });
    child.stderr.on('data', (chunk: Buffer) => {
        errors += chunk.toString();
        lacksSandbox ||= NO_SANDBOX.test(errors);
        errors = errors.slice(-2000);
    });

    try {
        const endpoint = await devToolsEndpoint(profileDir, exited);
        const cdp = await Cdp.connect(endpoint);

        return {
            cdp,
            exited: () => exited,
            async stop() {
                cdp.close();
                child.kill();

                const timer = setTimeout(() => child.kill('SIGKILL'), STOP_WITHIN_MS);

                await exited;
                clearTimeout(timer);
            },
        };
    } catch (error) {
        child.kill('SIGKILL');
        await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, LAST_WORDS_MS))]);

        const ErrorType = lacksSandbox ? NoSandboxError : Error;

        throw new ErrorType(`${error instanceof Error ? error.message : String(error)}${errors ? `; it said: ${errors.trim().split('\n').slice(-3).join(' / ')}` : ''}`, { cause: error });
    }
}

/** The browser's DevTools address, from the file Chromium writes in its profile once its port is open. */
async function devToolsEndpoint(profileDir: string, exited: Promise<void>) : Promise<string> {
    const file = path.join(profileDir, 'DevToolsActivePort');
    let hasExited = false;

    void exited.then(() => {
        hasExited = true;
    });

    for (const end = Date.now() + START_WITHIN_MS; Date.now() < end && !hasExited;) {
        if (existsSync(file)) {
            const [port, browserPath] = readFileSync(file, 'utf8').trim().split('\n');

            if (port && browserPath) {
                return `ws://127.0.0.1:${port.trim()}${browserPath.trim()}`;
            }
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error(hasExited ? 'Chromium stopped as it started' : `Chromium did not open its DevTools within ${START_WITHIN_MS / 1000} s`);
}

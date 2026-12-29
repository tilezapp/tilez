// Starts a browser check (README.md): builds the app and tilez-hub, makes a scratch data
// folder with the check's dashboard, starts the Hubitat stand-in if asked, the server, Chrome with a
// DevTools port, and the session that holds the page, and waits until the dashboard shows. Then run
// steps with step.mjs, and end with stop.mjs.
//
// Usage: node scripts/browser-check/start.mjs --dashboard <file.json> [--name main] [--hub <hub.json>]
//          [--size 1600x1000] [--scale 1] [--touch] [--first-start] [--admin-password <password>] [--home-network] [--no-build] [--headed] [--dir <folder>]
//   --dashboard  the dashboard file the server keeps, and the browser chooses on its first start
//   --hub        a Hubitat stand-in's config (hubitat_stub.mjs); the dashboard's connection points
//                at it: "host": "127.0.0.1:<its port>"
//   --scale      Chrome's device scale: the page's pixels are --size, the screen's this many times more,
//                in its screenshots and its screencast too (a display's page, displays.md DY-20)
//   --touch      leave the page a touch device (by default it is a computer without touch)
//   --first-start  stop at the first start's page, the dashboard on the server but not chosen
//   --admin-password  the hub's admin password (docs/specs/hub-pairing.md HP-1), set with its command
//                line: its admin page then asks for it (/signin). Pairing stays open, as without it
//   --home-network  the server serves the home network too, as a hub does by default: a display on the
//                Wi-Fi reaches it at this machine's address (displays.md). Only this machine otherwise
//   --no-build   use the builds there are (apps/app/dist, apps/tilez-hub/dist)
//   --dir        the check's folder (default: casa-browser-check in the temporary folder)
import { execFileSync, execSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const dir = path.resolve(option('--dir', path.join(os.tmpdir(), 'casa-browser-check')));
const dashboardFile = option('--dashboard');
const name = option('--name', 'main');
const hubFile = option('--hub');
const adminPassword = option('--admin-password');
const servesHomeNetwork = args.includes('--home-network');
const [width, height] = option('--size', '1600x1000').split('x').map(Number);
const scale = Number(option('--scale', '1'));
const ports = { server: 8180, devtools: 9333, session: 9444 };

if (!dashboardFile) {
  console.error('usage: node scripts/browser-check/start.mjs --dashboard <file.json> [--hub <hub.json>] (README.md)');
  process.exit(2);
}
if (existsSync(path.join(dir, 'state.json'))) {
  console.error(`browser-check: a check is set up in ${dir}; end it first: node scripts/browser-check/stop.mjs`);
  process.exit(2);
}

/** Waits until `ready` gives a value, or fails saying what it waited for. */
async function waitUntil(what, ready, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await ready();
    if (value) {
      return value;
    }
    if (Date.now() > end) {
      throw new Error(`browser-check: waited ${timeout / 1000} s for ${what}; see the logs in ${dir}`);
    }
    await sleep(200);
  }
}

const log = (file) => openSync(path.join(dir, file), 'a');
const pids = [];
/** A process that outlives this script, its output in a log of the check's folder. */
function background(command, commandArgs, file, options = {}) {
  const output = log(file);
  const child = spawn(command, commandArgs, { detached: true, stdio: ['ignore', output, output], windowsHide: true, ...options });
  child.unref();
  pids.push(child.pid);
  return child;
}
const saveState = (extra = {}) =>
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ url: `http://localhost:${ports.server}/dash`, dashboard: name, size: { width, height }, scale, touch: args.includes('--touch'), firstStart: args.includes('--first-start'), ports, pids, ...extra }, null, 2));

rmSync(dir, { recursive: true, force: true });
mkdirSync(path.join(dir, 'data', 'dashboards'), { recursive: true });
mkdirSync(path.join(dir, 'shots'));
copyFileSync(path.resolve(dashboardFile), path.join(dir, 'data', 'dashboards', `${name}.json`));

if (!args.includes('--no-build')) {
  console.log('Building the app and the server…');
  const output = log('build.log');
  for (const command of ['pnpm build:web', 'pnpm --filter @tilez/tilez-hub build']) {
    execSync(command, { cwd: root, stdio: ['ignore', output, output] });
  }
}

try {
  if (hubFile) {
    const hub = JSON.parse(readFileSync(hubFile, 'utf8'));
    ports.hub = hub.port ?? 8099;
    background(process.execPath, [path.join(here, 'hubitat_stub.mjs'), path.resolve(hubFile), path.join(dir, 'hub.log')], 'hub-stub.log');
  }
  // The admin password, set with the hub's command line as an owner sets a forgotten one; the password on its input.
  if (adminPassword !== undefined) {
    execFileSync(process.execPath, ['dist/cli.cjs', 'admin-password'], {
      cwd: path.join(root, 'apps', 'tilez-hub'),
      env: { ...process.env, CASA_DATA: path.join(dir, 'data') },
      input: `${adminPassword}\n`,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
  }

  background(process.execPath, ['dist/main.cjs'], 'server.log', {
    cwd: path.join(root, 'apps', 'tilez-hub'),
    env: {
      ...process.env,
      CASA_DATA: path.join(dir, 'data'),
      CASA_WEB_ROOT: path.join(root, 'apps', 'app', 'dist'),
      // Plain HTTP without a proxy, on this machine only; Chrome treats http://localhost as secure. With
      // --home-network, a hub's defaults: the home network's devices too, directly (CASA_HOME_NETWORK).
      ...(servesHomeNetwork ? { CASA_HOME_NETWORK: 'on' } : { CASA_PROXY_ADDRESSES: 'off' }),
      CASA_PORT: String(ports.server),
      CASA_MDNS: 'off',
      // The server's bridge refuses loopback unless allowed: the hub stand-in is on 127.0.0.1.
      // Stand-ins answer on 127.0.0.1: the kit's Hubitat one, or a check's own (a Hue bridge, say).
      CASA_NET_ALLOW: '127.0.0.1/32',
    },
  });
  saveState();
  await waitUntil('the server', () => existsSync(path.join(dir, 'server.log')) && /http on port/.test(readFileSync(path.join(dir, 'server.log'), 'utf8')), 20_000);

  const browser = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) {
    throw new Error('browser-check: no Chrome or Edge found; set CHROME_PATH');
  }
  background(
    browser,
    [
      `--remote-debugging-port=${ports.devtools}`,
      `--user-data-dir=${path.join(dir, 'profile')}`,
      `--window-size=${width},${height}`,
      ...(scale === 1 ? [] : [`--force-device-scale-factor=${scale}`]),
      '--no-first-run',
      '--no-default-browser-check',
      ...(args.includes('--headed') ? [] : ['--headless=new']),
      'about:blank',
    ],
    'chrome.log',
    // A window to watch: Windows keeps a hidden process's window hidden.
    args.includes('--headed') ? { windowsHide: false } : {},
  );
  saveState();
  await waitUntil('Chrome', () => fetch(`http://127.0.0.1:${ports.devtools}/json/version`).then((response) => response.ok, () => false), 20_000);

  background(process.execPath, [path.join(here, 'session.mjs'), dir], 'session.log');
  saveState();
  await waitUntil('the dashboard to show', () => existsSync(path.join(dir, 'ready')) || existsSync(path.join(dir, 'failed')), 60_000);
  if (existsSync(path.join(dir, 'failed'))) {
    throw new Error(`browser-check: the session failed: ${readFileSync(path.join(dir, 'failed'), 'utf8')}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error('The processes keep running for a look at them; end with: node scripts/browser-check/stop.mjs');
  process.exit(1);
}

console.log(`Ready: ${args.includes('--first-start') ? 'the first start' : `"${name}"`} at ${width}×${height}${args.includes('--touch') ? ', touch' : ', no touch'}. Folder: ${dir}`);
console.log('Run steps: node scripts/browser-check/step.mjs <steps.mjs>   End: node scripts/browser-check/stop.mjs');

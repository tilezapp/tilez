// Boots an iOS simulator, installs the app and starts it with the debug remote (SpikeRemote, Debug
// builds only), then waits until the page has loaded the app (its conformance hook is there): the
// remote's port opens at launch, before the WebView has loaded the page. For CI and the Mac hand-over.
//
// Usage: node scripts/ios-simulator.mjs <path to Casa.app> [--port 9333] [--device <name part>]
//   --device  a simulator whose name contains this (default: the first iPad, else the first iPhone,
//             of the newest iOS runtime)
// Prints the simulator's name and udid. Then: node scripts/conformance-report.mjs --ios 127.0.0.1:<port>
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { appIds } from './app_ids.mjs';
import { connectIos } from './ios-remote.mjs';

const BUNDLE_ID = appIds().app;
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const app = args[0];
const port = Number(option('--port', '9333'));
const wanted = option('--device');
if (!app || app.startsWith('--')) {
  console.error('usage: node scripts/ios-simulator.mjs <path to Casa.app> [--port 9333] [--device <name part>]');
  process.exit(2);
}

const simctl = (...simctlArgs) => execFileSync('xcrun', ['simctl', ...simctlArgs], { encoding: 'utf8' });

/** The simulator to use: newest iOS runtime, an iPad unless --device says otherwise. */
function chooseDevice() {
  const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j'));
  const runtimes = Object.keys(devices)
    .filter((runtime) => runtime.includes('iOS') && devices[runtime].length > 0)
    .sort((a, b) => {
      const version = (runtime) => runtime.replace(/.*iOS-/, '').split('-').map(Number);
      const [x, y] = [version(a), version(b)];
      return (y[0] - x[0]) || ((y[1] ?? 0) - (x[1] ?? 0));
    });
  for (const runtime of runtimes) {
    const list = devices[runtime];
    const device = wanted
      ? list.find((candidate) => candidate.name.includes(wanted))
      : (list.find((candidate) => candidate.name.includes('iPad')) ?? list.find((candidate) => candidate.name.includes('iPhone')));
    if (device) return { ...device, runtime };
  }
  throw new Error(`no available iOS simulator${wanted ? ` named like "${wanted}"` : ''}`);
}

function answers() {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

const device = chooseDevice();
console.log(`simulator: ${device.name} (${device.runtime.replace(/.*SimRuntime\./, '')}), ${device.udid}`);
// Every simulator shares the Mac's loopback: an app already listening on the port in another
// simulator would answer for the one started here (seen on D2). Stop it here first, if it runs.
if (device.state === 'Booted') {
  try {
    simctl('terminate', device.udid, BUNDLE_ID);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  } catch {
    // not running
  }
}
if (await answers()) {
  console.error(`port ${port} already answers: shut down the simulator using it, or give --port`);
  process.exit(1);
}
if (device.state !== 'Booted') {
  simctl('boot', device.udid);
}
simctl('bootstatus', device.udid, '-b');
simctl('install', device.udid, app);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// On a simulator booted for the first time, the first launch can fail with "did not return a
// process handle" although bootstatus said it was ready (seen on D2); a later attempt works.
for (let attempt = 1; ; attempt++) {
  try {
    // SIMCTL_CHILD_ variables reach the launched app's environment.
    execFileSync('xcrun', ['simctl', 'launch', '--terminate-running-process', device.udid, BUNDLE_ID], {
      encoding: 'utf8',
      env: { ...process.env, SIMCTL_CHILD_CASA_SPIKE_PORT: String(port) },
    });
    break;
  } catch (error) {
    if (attempt === 3) throw error;
    console.log(`launch failed (attempt ${attempt}), trying again in 5 s`);
    await sleep(5000);
  }
}

let remoteOpen = false;
for (let attempt = 0; attempt < 60 && !remoteOpen; attempt++) {
  remoteOpen = await answers();
  if (!remoteOpen) await sleep(1000);
}
if (!remoteOpen) {
  console.error(`the app did not open its debug remote on port ${port} within 60 s`);
  process.exit(1);
}

/** The page's state through the remote; undefined while it cannot answer. */
async function pageState() {
  try {
    const remote = await connectIos(`127.0.0.1:${port}`);
    try {
      return await remote.evaluate(
        "({ hook: typeof globalThis.__casaConformance, href: location.href, readyState: document.readyState })",
      );
    } finally {
      remote.close();
    }
  } catch {
    return undefined;
  }
}

let state;
for (let attempt = 0; attempt < 90; attempt++) {
  state = await pageState();
  if (state?.hook === 'object') {
    console.log(`debug remote on 127.0.0.1:${port}; the page has loaded (${state.href})`);
    process.exit(0);
  }
  await sleep(1000);
}
console.error(`the page did not load the app within 90 s; last seen: ${JSON.stringify(state ?? 'no answer')}`);
process.exit(1);

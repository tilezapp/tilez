// Runs the bridge conformance suite (packages/bridge/src/conformance.ts) in a running shell and
// prints the results, then the driver sandbox check (apps/app/src/drivers/sandbox_check.ts).
// Starts the suite's peers (HTTP, WebSocket and TCP echo) on this machine.
//
// Usage: node scripts/conformance-report.mjs (--port 9222 | --ios host:port) [--host <address>]
//          [--soak <seconds>] [--only <case prefix> | --only sandbox] [--timeout <seconds>]
//   --port   the DevTools port: Electron started with --remote-debugging-port, or an Android
//            WebView forwarded by scripts/android-debug.mjs
//   --ios    the debug remote of the iOS shell (see scripts/ios-remote.mjs)
//   --host   how the shell reaches this machine: 127.0.0.1 for Electron and the iOS simulator
//            (default), 10.0.2.2 for the Android emulator, this machine's LAN address for a device
//   --timeout how long a part (the suite, the sandbox check) may take before the script gives up
//            (default 600): a page that is hidden (a lock screen in front of it) can stall forever
// Prints the page's address and visibility first. Exit code 1 when a case fails or a part times out.
import { connectIos } from './ios-remote.mjs';
// Node 22.18+ loads the TypeScript source directly (type stripping).
import { startConformanceServer } from '../packages/bridge-node/src/conformance_server.ts';

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const port = option('--port');
const ios = option('--ios');
const host = option('--host') ?? '127.0.0.1';
const soakSeconds = Number(option('--soak') ?? 5);
const only = option('--only');
const timeoutMs = Number(option('--timeout') ?? 600) * 1000;
if (!port && !ios) {
  console.error('conformance-report: give --port or --ios');
  process.exit(2);
}

/** `evaluateInPage`, given up after `--timeout`. */
async function evaluateWithTimeout(expression, what) {
  let timer;
  try {
    return await Promise.race([
      evaluateInPage(expression),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what}: no answer from the page in ${timeoutMs / 1000} s`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Evaluates an expression that yields a promise of JSON text, in the page. */
async function evaluateInPage(expression) {
  if (ios) {
    const remote = await connectIos(ios);
    try {
      return await remote.evaluate(expression);
    } finally {
      remote.close();
    }
  }

  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((target) => target.type === 'page' && !target.url.startsWith('devtools://'));
  if (!page) throw new Error(`no page on port ${port}`);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve));
  const answer = new Promise((resolve) => socket.addEventListener('message', (event) => resolve(JSON.parse(event.data))));
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const reply = await answer;
  socket.close();
  if (reply.result?.exceptionDetails) {
    throw new Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text);
  }
  return reply.result?.result?.value;
}

// Listen on every interface when the shell is not on this machine.
const server = await startConformanceServer(host === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0', host);
let failed = 0;
try {
  const options = { soakSeconds, ...(only ? { only: [only] } : {}) };
  const suite = `globalThis.__casaConformance.run(${JSON.stringify(server.target)}, ${JSON.stringify(options)})`;
  const sandbox = `globalThis.__casaConformance.sandbox(${JSON.stringify(server.target)}).then((results) => results.map((result) => ({ ...result, name: 'sandbox: ' + result.name, ms: 0 })))`;
  const parts = only === 'sandbox' ? [sandbox] : only ? [suite] : [suite, sandbox];
  // The app may still be loading (a shell restarted just before): wait for its conformance hook.
  // A hidden page throttles or freezes its timers, and the suite waits on them: say so up front.
  const pageCheck = "JSON.stringify({ href: location.href, visibility: document.visibilityState, hook: typeof globalThis.__casaConformance })";
  let page = '';
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      page = await evaluateWithTimeout(pageCheck, 'page check');
    } catch (error) {
      page = `no answer (${error.message})`;
    }
    if (page.includes('"hook":"object"')) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log(`page: ${page}`);
  if (!page.includes('"hook":"object"')) throw new Error('the page did not load the app (no conformance hook) within 60 s');
  const results = [];
  for (const part of parts) {
    results.push(...JSON.parse(await evaluateWithTimeout(`${part}.then((results) => JSON.stringify(results))`, part === sandbox ? 'sandbox check' : 'suite')));
  }
  for (const result of results) {
    if (!result.ok) failed++;
    const detail = result.detail ? `  (${result.detail})` : '';
    console.log(`${result.ok ? 'pass' : 'FAIL'}  ${String(result.ms).padStart(6)} ms  ${result.name}${detail}`);
  }
  console.log(`${results.length - failed} of ${results.length} passed`);
} finally {
  await server.close();
}
process.exit(failed > 0 ? 1 : 0);

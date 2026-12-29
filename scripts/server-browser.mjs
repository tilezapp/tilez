// Starts Chrome or Edge with a DevTools port on the Tilez Hub's address, pairs it with a fresh
// code from the server's command line, and waits until the app has loaded (its conformance hook is
// there). Then: node scripts/conformance-report.mjs --port <port>. For CI and checks by hand.
//
// The server runs without a proxy on this machine (CASA_PROXY_ADDRESSES=off): plain HTTP on
// localhost, which the browser treats as secure. It gets a profile of its own.
//
// Usage: node scripts/server-browser.mjs [--url http://localhost:8080/] [--data <CASA_DATA>]
//          [--port 9230] [--browser <path>] [--headless] [--no-sandbox]
//   --data     the server's data folder (default: CASA_DATA, else ./data), for its command line
//   --browser  default: CHROME_PATH, else Chrome or Edge where they are usually installed
//   --no-sandbox  passed on to the browser (CI runners whose kernel does not allow its sandbox)
// The browser keeps running; its process id is printed.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const url = new URL(option('--url', 'http://localhost:8080/'));
const data = path.resolve(option('--data', process.env.CASA_DATA ?? 'data'));
const port = Number(option('--port', '9230'));
const headless = args.includes('--headless');

const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
const browser = option('--browser') ?? candidates.find((candidate) => candidate && existsSync(candidate));
if (!browser) {
  console.error('server-browser: no Chrome or Edge found; give --browser');
  process.exit(2);
}

const profile = mkdtempSync(path.join(os.tmpdir(), 'casa-browser-'));
const child = spawn(
  browser,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...(headless ? ['--headless=new'] : []),
    ...(args.includes('--no-sandbox') ? ['--no-sandbox'] : []),
    new URL('/pair', url).href,
  ],
  { detached: true, stdio: 'ignore' },
);
child.unref();
console.log(`browser: ${path.basename(browser)}, pid ${child.pid}, DevTools on ${port}, profile ${profile}`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Evaluates an expression in the browser's page; undefined while it cannot. */
async function evaluate(expression) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((target) => target.type === 'page' && target.url.startsWith(url.origin));
    if (!page) return undefined;
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    const answer = new Promise((resolve) => socket.addEventListener('message', (event) => resolve(JSON.parse(event.data))));
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const reply = await answer;
    socket.close();
    return reply.result?.result?.value;
  } catch {
    return undefined;
  }
}

async function waitFor(what, expression, seconds) {
  for (let attempt = 0; attempt < seconds; attempt++) {
    const value = await evaluate(expression);
    if (value) return value;
    await sleep(1000);
  }
  console.error(`server-browser: ${what} did not happen within ${seconds} s; the page: ${JSON.stringify(await evaluate('location.href'))}`);
  process.exit(1);
}

await waitFor('the pairing page', "location.pathname === '/pair' && document.readyState === 'complete' && !!document.getElementById('code')", 60);

// The code from the server's command line, as an owner would get it.
const cli = path.resolve('apps/tilez-hub/dist/cli.cjs');
const output = execFileSync(process.execPath, [cli, 'pair'], { env: { ...process.env, CASA_DATA: data }, encoding: 'utf8' });
const code = /Pairing code: (\S+)/.exec(output)?.[1];
if (!code) {
  console.error(`server-browser: no code from the command line: ${output}`);
  process.exit(1);
}

await evaluate(`(() => {
  document.getElementById('code').value = ${JSON.stringify(code)};
  document.getElementById('name').value = 'Conformance browser';
  document.getElementById('form').requestSubmit();
  return true;
})()`);
const state = await waitFor(
  'pairing and loading the app',
  "typeof globalThis.__casaConformance === 'object' && JSON.stringify({ href: location.href, secure: isSecureContext })",
  60,
);
console.log(`browser: paired, the app has loaded: ${state}`);

// Checks the running app through a DevTools port (Electron started with --remote-debugging-port, or
// an Android WebView forwarded by scripts/android-debug.mjs): reloads it, prints console errors and
// warnings, optionally reads the frame-time overlay and changes screens, and saves a screenshot.
//
// Usage: node scripts/page-check.mjs --port 9222 --out shot.png [--wait 15] [--size 1184x760x1.5]
//          [--no-reload] [--frames] [--screens]
//   --size     emulate the page size and pixel ratio (1184x760x1.5 is the legacy screenshot's)
//   --frames   turn on the frame-time overlay (#frames) and print it
//   --screens  click the second screen's button, capture mid-slide and after, and go back
//              (writes <out>-slide.png and <out>-screen2.png)
// On an Android WebView, screenshots through DevTools miss the canvases; use `adb shell screencap`.
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const port = option('--port', '9222');
const out = option('--out', 'page-check.png');
const waitSeconds = Number(option('--wait', '15'));
const size = option('--size');

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((target) => target.type === 'page' && !target.url.startsWith('devtools://'));
if (!page) {
  console.error(`page-check: no page on port ${port}`);
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener('open', resolve));
let nextId = 0;
const calls = new Map();
const start = Date.now();
const stamp = () => `${((Date.now() - start) / 1000).toFixed(1)}s`;
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    calls.get(message.id)?.(message);
  } else if (message.method === 'Runtime.exceptionThrown') {
    console.log(stamp(), 'EXCEPTION', message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  } else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
    console.log(stamp(), message.params.type, message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
  }
});
const call = (method, params = {}) =>
  new Promise((resolve) => {
    calls.set(++nextId, resolve);
    socket.send(JSON.stringify({ id: nextId, method, params }));
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
const shot = async (file) => {
  const result = await call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(result.result.data, 'base64'));
  console.log('saved', file);
};
const click = async (fractionX, fractionY) => {
  const { width, height } = await evaluate('({ width: innerWidth, height: innerHeight })');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await call('Input.dispatchMouseEvent', { type, x: width * fractionX, y: height * fractionY, button: 'left', clickCount: 1 });
  }
};
const overlay = () => evaluate("document.getElementById('frame-overlay')?.textContent ?? '(no overlay)'");

await call('Runtime.enable');
if (size) {
  const [width, height, ratio] = size.split('x').map(Number);
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: ratio ?? 1, mobile: false });
}
if (!args.includes('--no-reload')) {
  await call('Page.reload', { ignoreCache: true });
}
await sleep(waitSeconds * 1000);

const state = await evaluate('({ visibility: document.visibilityState, locale: globalThis.casaHost?.locale ?? null })');
console.log('page:', JSON.stringify(state), state?.visibility === 'hidden' ? '(hidden: canvases and video may not be painted)' : '');
if (args.includes('--frames')) {
  await evaluate("location.hash = 'frames'");
  await sleep(4000);
  console.log('frames:', await overlay());
}
await shot(out);

if (args.includes('--screens')) {
  const base = out.replace(/\.png$/, '');
  // The side menu's second screen button and the first one, as fractions of the page.
  await click(0.955, 0.195);
  await sleep(90);
  await shot(`${base}-slide.png`);
  await sleep(4000);
  if (args.includes('--frames')) {
    console.log('frames, screen 2:', await overlay());
  }
  await shot(`${base}-screen2.png`);
  await click(0.955, 0.07);
  await sleep(1000);
}

socket.close();

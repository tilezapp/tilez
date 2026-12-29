// Prepares a connected Android device/emulator for debugging the WebView from VS Code:
// optionally installs the debug APK, starts the app, and forwards the WebView DevTools
// socket to a local TCP port (default 9223) that the VS Code "chrome" attach config uses.
//
// Usage: node scripts/android-debug.mjs [--install] [--dev] [--port 9223]
//   --install  adb install -r the debug APK first (build it with `./gradlew assembleDebug` in apps/android)
//   --dev      load the Vite dev server (adb reverse :5173) instead of the bundled assets
//   With several devices attached, set ANDROID_SERIAL to the one to use.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIds } from './app_ids.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The debug build's id (applicationIdSuffix in apps/android/app/build.gradle.kts); the activity
// keeps the Kotlin package's name.
const APP_ID = `${appIds().app}.debug`;
const ACTIVITY = `${APP_ID}/app.casa.MainActivity`;
const APK = join(root, 'apps', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const DEV_PORT = 5173;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const portIndex = args.indexOf('--port');
const localPort = portIndex >= 0 ? Number(args[portIndex + 1]) : 9223;

function fail(message) {
  console.error(`android-debug: ${message}`);
  process.exit(1);
}

function findAdb() {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ??
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : undefined);
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const candidate = sdk ? join(sdk, 'platform-tools', exe) : undefined;
  return candidate && existsSync(candidate) ? candidate : 'adb'; // else rely on PATH
}

const adb = findAdb();

function run(adbArgs, { allowFail = false } = {}) {
  const result = spawnSync(adb, adbArgs, { encoding: 'utf8' });
  if (result.error) fail(`cannot run adb (${result.error.message}). Install Android platform-tools or set ANDROID_HOME.`);
  if (result.status !== 0 && !allowFail) {
    fail(`adb ${adbArgs.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout.trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Exactly one device in "device" state, or the one named by ANDROID_SERIAL (which adb itself honours).
const devices = run(['devices']).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[0]);
const ready = devices.filter((p) => p[1] === 'device');
if (ready.length === 0) fail(`no device ready. adb devices:\n${devices.map((d) => d.join(' ')).join('\n') || '(none)'}`);
if (ready.length > 1 && !ready.some((d) => d[0] === process.env.ANDROID_SERIAL)) fail(`several devices connected (${ready.map((d) => d[0]).join(', ')}); disconnect all but one or set ANDROID_SERIAL.`);

// 2. Install.
if (flag('--install')) {
  if (!existsSync(APK)) fail(`no APK at ${APK}. Build it first: ./gradlew assembleDebug (in apps/android)`);
  console.log(run(['install', '-r', APK]));
}

// 3. Start (force-stop first so the intent extras apply).
const startArgs = ['shell', 'am', 'start', '-S', '-n', ACTIVITY];
if (flag('--dev')) {
  run(['reverse', `tcp:${DEV_PORT}`, `tcp:${DEV_PORT}`]);
  startArgs.push('--es', 'casaDevUrl', `http://localhost:${DEV_PORT}/`);
}
run(startArgs);

// 4. Wait for the process and its WebView DevTools socket.
let pid = '';
let socket = '';
for (let i = 0; i < 40 && !socket; i++) {
  await sleep(500);
  pid = run(['shell', 'pidof', APP_ID], { allowFail: true }).split(/\s+/)[0] ?? '';
  if (!pid) continue;
  const unix = run(['shell', 'cat', '/proc/net/unix'], { allowFail: true });
  if (unix.includes(`webview_devtools_remote_${pid}`)) socket = `webview_devtools_remote_${pid}`;
}
if (!socket) {
  fail('app started but no WebView DevTools socket appeared. Is it a debug build (debuggable=true)?');
}

// 5. Forward.
run(['forward', `tcp:${localPort}`, `localabstract:${socket}`]);
console.log(`WebView DevTools forwarded: http://localhost:${localPort}/json (pid ${pid})`);

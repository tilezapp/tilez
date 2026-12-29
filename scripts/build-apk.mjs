// Builds the Android app as an APK to sideload, from the code as it is now, committed or not: the
// web app, copied into the shell, and Gradle's debug build. Writes dist/android/casa.apk, over the
// one before. An APK of a given commit is CI's (.github/workflows/ci.yml, the artifact
// casa-android-debug).
//
// Usage: node scripts/build-apk.mjs [--install]      (pnpm apk)
//   --install  also installs it with adb on the connected device (ANDROID_SERIAL to choose one)
//
// Android installs only signed APKs: Gradle signs debug builds with the build machine's own debug
// key (~/.android/debug.keystore, made on the first build), so there is nothing to set up. An
// update installs over an earlier APK only when both come from the same machine; else uninstall
// first (which deletes the app's data). The debug build's ID ends in .debug ("Tilez dev"),
// so it installs beside the Play build (docs/android-release.md). A debug build also lets Chrome's DevTools inspect the page
// (chrome://inspect), which helps when looking into what a tester found.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = join(root, 'apps', 'android');
const builtApk = join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const isWindows = process.platform === 'win32';
const shouldInstall = process.argv.includes('--install');

function fail(message) {
    console.error(`build-apk: ${message}`);
    process.exit(1);
}

function run(command, args, options = {}) {
    console.log(`> ${command} ${args.join(' ')}`);
    const result = spawnSync(command, args, { stdio: 'inherit', shell: isWindows, ...options });
    if (result.status !== 0) {
        fail(`${command} ${args.join(' ')} failed (exit ${result.status ?? result.signal})`);
    }
}

/** adb from the Android SDK (as scripts/android-debug.mjs finds it), else from the PATH. */
function findAdb() {
    const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : undefined);
    const candidate = sdk ? join(sdk, 'platform-tools', isWindows ? 'adb.exe' : 'adb') : undefined;

    return candidate && existsSync(candidate) ? candidate : 'adb';
}

run('pnpm', ['build:web'], { cwd: root });
run('node', [join('scripts', 'sync-web.mjs'), 'android'], { cwd: root });
run(`"${join(androidDir, isWindows ? 'gradlew.bat' : 'gradlew')}"`, ['assembleDebug'], { cwd: androidDir, shell: true });

if (!existsSync(builtApk)) {
    fail(`Gradle finished but ${builtApk} is not there`);
}

const outDir = join(root, 'dist', 'android');
mkdirSync(outDir, { recursive: true });
const apk = join(outDir, 'casa.apk');
copyFileSync(builtApk, apk);
console.log(`\nAPK: ${apk}`);
console.log('Sideload it: copy it to the device and open it there (allow installing from that app), or adb install -r it.');

if (shouldInstall) {
    run(findAdb(), ['install', '-r', apk], { cwd: root, shell: false });
}

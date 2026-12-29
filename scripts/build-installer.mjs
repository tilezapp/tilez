// Makes the desktop app's installer with electron-builder (docs/specs/electron-installers.md), for the
// platform it runs on:
//   Windows: Tilez-Setup-<version>.exe (NSIS, for the user, x64; unsigned until EI-10).
//   macOS:   Tilez-<version>.dmg (one app for Apple silicon and Intel), signed and notarised (EI-9)
//            when the signing settings below are there; else signed with the Mac's own Developer ID
//            certificate if its keychain has one, or not at all.
// Usage: node scripts/build-installer.mjs
//   Run after `pnpm build:web` and `pnpm build:electron` (`pnpm package:installer` does all three).
//
// It packs what scripts/package-electron.mjs packs: the shell's bundle (apps/electron/dist, its
// dependencies inside), and the web app (apps/app/dist) as resources/www. The package is named
// `tilez`, which names its folder (Windows: %LOCALAPPDATA%\Programs\tilez); the shell keeps its data
// where it always was, whatever the name (src/main.ts, EI-3). Its version is the app's one version,
// x.y.z.MDDN (EI-4), apps/app/package.json. The result is in apps/electron/out/installers.
//
// The Mac's signing, from the environment (the release workflow sets them from its secrets):
//   CSC_LINK, CSC_KEY_PASSWORD     the Developer ID Application certificate (.p12, as base64 or a path) and its password
//   APPLE_API_KEY                  the App Store Connect key (.p8) to notarise with: its path
//   APPLE_API_KEY_ID, APPLE_API_ISSUER   its id and its issuer's
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIds } from './app_ids.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronDir = join(root, 'apps', 'electron');
const webDist = join(root, 'apps', 'app', 'dist');
const shellDist = join(electronDir, 'dist');
const stage = join(electronDir, 'out', 'installer-app');
const output = join(electronDir, 'out', 'installers');
const { version } = JSON.parse(readFileSync(join(root, 'apps', 'app', 'package.json'), 'utf8'));
const require = createRequire(join(electronDir, 'package.json'));
const electronVersion = JSON.parse(readFileSync(require.resolve('electron/package.json'), 'utf8')).version;
const { Arch, build, Platform } = require('electron-builder');

function fail(message) {
    console.error(`build-installer: ${message}`);
    process.exit(1);
}

if (process.platform !== 'win32' && process.platform !== 'darwin') {
    fail('this makes the installers for Windows and the Mac, on each of them');
}
if (!existsSync(join(webDist, 'index.html'))) {
    fail('no web app in apps/app/dist: run pnpm build:web first');
}
if (!existsSync(join(shellDist, 'main.js'))) {
    fail('no shell in apps/electron/dist: run pnpm build:electron first');
}

// The app as it is installed: the shell's bundle and a package.json with nothing to install.
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(shellDist, join(stage, 'dist'), { recursive: true, filter: (source) => !source.endsWith('.map') });
// Windows shows the maker as the app's company and publisher.
const ids = appIds();
// The packager takes three numbers as the version; the app reads its own as casaVersion (EI-4).
const [major, minor, patch, last] = version.split('.');
const shortVersion = `${major}.${minor}.${patch}`;
writeFileSync(join(stage, 'package.json'), `${JSON.stringify({ name: 'tilez', productName: 'Tilez', version: shortVersion, casaVersion: version, description: 'Tilez', author: ids.maker, main: 'dist/main.js' }, null, 2)}\n`);
rmSync(output, { recursive: true, force: true });

const common = {
    // Kept forever: the installer finds the installed app by it.
    appId: ids.desktop,
    productName: 'Tilez',
    electronVersion,
    directories: { output },
    files: ['dist/**/*', 'package.json'],
    extraResources: [{ from: webDist, to: 'www' }],
    npmRebuild: false,
};

/** Windows: the NSIS installer (EI-1). */
function windows() {
    // Settings → Apps shows the whole version, not the packager's three numbers.
    writeFileSync(join(stage, 'installer.nsh'), `!macro customInstall\n  WriteRegStr SHELL_CONTEXT "\${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "${version}"\n!macroend\n`);

    return {
        targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
        config: {
            ...common,
            // The runtime installed for development: nothing to download for it.
            electronDist: dirname(require('electron')),
            // The runtime's own sample app, which comes with electronDist and is not Tilez's.
            afterPack: (context) => rmSync(join(context.appOutDir, 'resources', 'default_app.asar'), { force: true }),
            // The four numbers as the files' version; the installer's needs three (EI-4).
            buildVersion: version,
            win: {
                icon: join(webDist, 'app-icon-512.png'),
            },
            nsis: {
                // For the user who runs it, no administrator, shortcuts on the desktop and in the Start menu (EI-1).
                oneClick: true,
                perMachine: false,
                shortcutName: 'Tilez',
                // Settings → Apps: the name alone; its version is written by installer.nsh.
                uninstallDisplayName: 'Tilez',
                // The data stays when it is uninstalled (EI-3).
                deleteAppDataOnUninstall: false,
                artifactName: `Tilez-Setup-${version}.\${ext}`,
                include: join(stage, 'installer.nsh'),
            },
        },
    };
}

/** The service types the app may browse for: the iOS app's list (apps/ios/project.yml), which the Mac asks for the same way. */
function bonjourServices() {
    const yml = readFileSync(join(root, 'apps', 'ios', 'project.yml'), 'utf8');
    const list = /NSBonjourServices:\r?\n((?:\s+- _[\w-]+\._tcp\r?\n)+)/.exec(yml)?.[1];
    if (!list) {
        fail('apps/ios/project.yml: no NSBonjourServices list to take');
    }

    return [...list.matchAll(/- (_[\w-]+\._tcp)/g)].map((match) => match[1]);
}

/** The Mac: the disk image, signed and notarised where the settings are there (EI-2, EI-9). */
function mac() {
    const notarises = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
    if (process.env.CSC_LINK && !notarises) {
        fail('CSC_LINK is set but not APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER: a signed app that is not notarised does not open when downloaded');
    }

    // Apple takes at most three numbers in a build number: the year and the last, as the iOS app's
    // (apps/ios/project.yml), which grows from December to March.
    const buildNumber = last === undefined ? '1' : `${new Date().getFullYear() % 100}.${last}`;

    return {
        targets: Platform.MAC.createTarget(['dmg'], Arch.universal),
        config: {
            ...common,
            buildVersion: buildNumber,
            mac: {
                icon: join(electronDir, 'build', 'icon-mac.png'),
                category: 'public.app-category.utilities',
                // The hardened runtime, which notarising needs, with what Electron needs under it.
                hardenedRuntime: true,
                entitlements: join(electronDir, 'build', 'entitlements.mac.plist'),
                entitlementsInherit: join(electronDir, 'build', 'entitlements.mac.plist'),
                notarize: notarises,
                extendInfo: {
                    // The local network, which macOS 15 asks the user for, as the iOS app does.
                    NSLocalNetworkUsageDescription: 'Tilez connects to devices on your local network to show their status and control them, and looks for them there.',
                    NSBonjourServices: bonjourServices(),
                },
            },
            dmg: {
                artifactName: `Tilez-${version}.\${ext}`,
                // The mounted volume's name: the whole version, not electron-builder's three numbers
                // and arch ("Tilez 1.0.1-universal").
                title: `Tilez ${version}`,
                // The image signed too, where the app is notarised: the release workflow then notarises it and checks it as Gatekeeper does.
                sign: notarises,
            },
        },
    };
}

const { targets, config } = process.platform === 'win32' ? windows() : mac();

await build({ targets, projectDir: stage, config });

console.log(`installer: ${output}`);

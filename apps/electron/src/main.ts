import { BrowserWindow, Menu, app, nativeImage, net, protocol } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BRIDGE_LEVEL } from '@tilez/bridge-node';
import { installBridgeHost } from './bridge_host';
import { createShellUpdates, type ShellUpdates } from './updates';

const SCHEME = 'casa';
const APP_ORIGIN = `${SCHEME}://app`;
// Development only: Vite dev server, e.g. http://localhost:5173/
const devUrl = app.isPackaged ? undefined : process.env.CASA_DEV_URL;

// The app's data stays where it has always been (the package's first name, `@casa/electron`),
// whatever the package or the installer is called: its dashboards, storage and window
// (electron-installers EI-3). A run given its own folder (--user-data-dir, the scratch profiles of
// checks) keeps that one.
if (!app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', path.join(app.getPath('appData'), '@casa', 'electron'));
}

// A standard + secure scheme gives the app a secure-context origin (needed for WebCodecs).
protocol.registerSchemesAsPrivileged([
    {
        scheme: SCHEME,
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    },
]);

// dist/main.js -> apps/electron/dist; the built web app is apps/app/dist.
const webRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'www')
    : path.resolve(__dirname, '..', '..', 'app', 'dist');

// Everything under /sandbox/ (driver and probe workers) is served without network access: no
// fetch, WebSocket or other connection, and scripts only from the app and from blob: URLs (an
// installed driver's module), so a driver cannot load a script from elsewhere either.
const SANDBOX_CSP = "default-src 'none'; script-src 'self' blob:";

/** The app's updates; made once the app is ready (it needs the user data folder). */
let updates: ShellUpdates;

function registerAppProtocol() : void {
    protocol.handle(SCHEME, async (request) => {
        const url = new URL(request.url);
        if (url.host !== 'app') {
            return new Response('Not found', { status: 404 });
        }

        // The built-in bundle, or a release downloaded since (updates.ts), fixed until the next load.
        const root = updates.webRoot();
        const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
        const file = path.normalize(path.join(root, relative));
        // Refuse path traversal out of the web root.
        if (file !== root && !file.startsWith(root + path.sep)) {
            return new Response('Forbidden', { status: 403 });
        }

        const response = await net.fetch(pathToFileURL(file).toString());
        if (!relative.startsWith('/sandbox/')) {
            return response;
        }

        const headers = new Headers(response.headers);
        headers.set('Content-Security-Policy', SANDBOX_CSP);

        return new Response(response.body, { status: response.status, headers });
    });
}

function isAllowedOrigin(url: string) : boolean {
    // Not `URL.origin`: Node reports "null" for non-special schemes such as casa://.
    const originOf = (value: string) : string => {
        const parsed = new URL(value);

        return `${parsed.protocol}//${parsed.host}`;
    };
    try {
        const origin = originOf(url);

        return origin === APP_ORIGIN || (devUrl !== undefined && origin === originOf(devUrl));
    } catch {
        return false;
    }
}

/**
 * No menu on Windows and Linux (issue #7): the app is its window, as on a tablet; it has its own
 * settings and reload. macOS keeps a minimal one in its menu bar: the app's (About, Hide, Quit with
 * ⌘Q) and Edit, without which copy and paste do not work in text fields there.
 */
function setMenu() : void {
    if (process.platform !== 'darwin') {
        Menu.setApplicationMenu(null);

        return;
    }

    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
}

/**
 * The app's version as its package.json has it: `casaVersion` where the installer's packager needed
 * three numbers as `version` (scripts/build-installer.mjs; electron-installers EI-4), else `version`
 * (the folder of scripts/package-electron.mjs; 0.0.0 unpackaged).
 */
function packagedVersion() : string {
    try {
        const appPackage: unknown = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
        if (typeof appPackage === 'object' && appPackage !== null && 'casaVersion' in appPackage && typeof appPackage.casaVersion === 'string') {
            return appPackage.casaVersion;
        }
    } catch {
        // Inside the app's archive it is always there; without it, Electron's own reading below.
    }

    return app.getVersion();
}

/**
 * The version macOS's About box shows: the app's, one for every shell (apps/app/package.json).
 * A packaged app has it as its own version; a development run is Electron's own bundle with
 * apps/electron's package.json (0.0.0), so it reads the app's from the source tree.
 */
function appVersion() : string {
    if (app.isPackaged) {
        return packagedVersion();
    }

    try {
        const appPackage: unknown = JSON.parse(readFileSync(path.resolve(__dirname, '..', '..', 'app', 'package.json'), 'utf8'));
        if (typeof appPackage === 'object' && appPackage !== null && 'version' in appPackage && typeof appPackage.version === 'string') {
            return appPackage.version;
        }
    } catch {
        // No source tree to read: the About box shows Electron's version for the app instead.
    }

    return app.getVersion();
}

/** macOS only: the About box names the app Tilez and shows its version, not Electron's. */
function setAboutPanel() : void {
    if (process.platform !== 'darwin') {
        return;
    }

    app.setAboutPanelOptions({ applicationName: 'Tilez', applicationVersion: appVersion() });
}

/**
 * Windows and Linux draw no title bar (the owner, 2026-10-18: as VS Code looks): the window's
 * buttons are drawn over the page's top right, and the page keeps a strip of this height for them,
 * which moves the window (index.html, `#title-bar`, from `env(titlebar-area-*)`). macOS keeps its own.
 */
const TITLE_BAR_HEIGHT = 32;

/** The page in full screen: no title bar's strip, and no room kept for it, by the page or what lies over it (issue #28). */
const FULL_SCREEN_CSS = '#title-bar { display: none !important; } :root { --casa-top-inset: env(safe-area-inset-top) !important; }';

/** Whether the window was full screen when last closed, kept next to the app's storage. */
const windowStateFile = () : string => path.join(app.getPath('userData'), 'window.json');

function wasFullScreen() : boolean {
    try {
        return (JSON.parse(readFileSync(windowStateFile(), 'utf8')) as { fullScreen?: unknown }).fullScreen === true;
    } catch {
        return false;
    }
}

function keepFullScreen(fullScreen: boolean) : void {
    try {
        writeFileSync(windowStateFile(), `${JSON.stringify({ fullScreen })}\n`);
    } catch {
        // Not kept: the next start is in a window.
    }
}

function createWindow() : void {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        backgroundColor: '#000000',
        // Full screen as it was left (F11, below): the screen's whole area, no taskbar, no window buttons.
        fullscreen: wasFullScreen(),
        ...(process.platform === 'darwin'
            ? {}
            : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#000000', symbolColor: '#ffffff', height: TITLE_BAR_HEIGHT } }),
        // The app icon, from the web app (scripts/make-app-icons.mjs): the taskbar's and the title bar's.
        icon: path.join(webRoot, 'app-icon-512.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            // The regional format, which the page cannot read itself: see HostInfo.locale. The version
            // (the app's, packagedVersion(); 0.0.0 unpackaged) and the bridge level
            // for HostInfo, which the sandboxed preload cannot import.
            additionalArguments: [`--casa-locale=${app.getSystemLocale()}`, `--casa-version=${packagedVersion()}`, `--casa-bridge-level=${BRIDGE_LEVEL}`],
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });

    // Origin lock: the page may never navigate away or open windows.
    win.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedOrigin(url)) {
            event.preventDefault();
        }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    // F11 goes in and out of full screen, as in a browser and VS Code; the page never sees it.
    win.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat) {
            event.preventDefault();
            win.setFullScreen(!win.isFullScreen());
        }
    });

    // In full screen the window's buttons are gone, but the page still sees their overlay's size
    // (`env(titlebar-area-height)`), so it is told here to drop the title bar's strip. Inserted CSS
    // goes with each load of the page, so it is inserted again after one. The state comes from the
    // event: during `leave-full-screen` the window still says it is full screen.
    let fullScreenCss: string | undefined;
    const fitTitleBar = async (isFullScreen: boolean) : Promise<void> => {
        if (isFullScreen && fullScreenCss === undefined) {
            fullScreenCss = await win.webContents.insertCSS(FULL_SCREEN_CSS);
        } else if (!isFullScreen && fullScreenCss !== undefined) {
            const inserted = fullScreenCss;
            fullScreenCss = undefined;
            await win.webContents.removeInsertedCSS(inserted);
        }
    };
    win.webContents.on('dom-ready', () => {
        fullScreenCss = undefined;
        void fitTitleBar(win.isFullScreen());
    });
    win.on('enter-full-screen', () => {
        keepFullScreen(true);
        void fitTitleBar(true);
    });
    win.on('leave-full-screen', () => {
        keepFullScreen(false);
        void fitTitleBar(false);
    });

    updates.attach(win, devUrl ?? `${APP_ORIGIN}/index.html`);
}

async function start() : Promise<void> {
    await app.whenReady();
    updates = createShellUpdates(webRoot, devUrl !== undefined);
    registerAppProtocol();
    // App-private files of the `storage` bridge operations.
    installBridgeHost(isAllowedOrigin, path.join(app.getPath('userData'), 'storage'), updates.updates);
    // macOS takes the dock's icon from the app bundle, which the development runs do not have. A
    // packaged app keeps the bundle's: the web app's icon is a full square, too big in the dock.
    if (!app.isPackaged) {
        app.dock?.setIcon(nativeImage.createFromPath(path.join(webRoot, 'app-icon-512.png')));
    }
    setMenu();
    setAboutPanel();
    createWindow();
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
}

void start();

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

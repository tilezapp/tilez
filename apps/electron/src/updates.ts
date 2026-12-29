import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { BRIDGE_LEVEL, createBundleStore, createBundleUpdater, DEVELOPMENT_PUBLIC_KEY, RELEASE_PUBLIC_KEYS, type AppUpdates } from '@tilez/bridge-node';

// The Electron shell's updates of the app (docs/specs/app-updates.md AU-21 to AU-27), with the
// shared store and updater of @tilez/bridge-node: tilez-cloud is asked 30 seconds after the start and
// then every 6 hours or so; a release it has is downloaded beside the built-in bundle and takes over
// at the next start, or when the page asks (`app.applyUpdate`, at a quiet moment). A release on
// trial that does not say it started within a minute is gone back from.
//
// A development run does not update (AU-30) unless CASA_UPDATES=on; CASA_UPDATES_SERVER points it at
// a local tilez-cloud. Only a development run takes releases signed with the development key.

const SERVER = process.env.CASA_UPDATES_SERVER ?? 'https://cloud.tilezapp.com';
const FIRST_CHECK_MS = 30_000;
const CHECK_MS = 6 * 60 * 60_000;
const JITTER_MS = 30 * 60_000;
/** How long a release on trial has to say it started (AU-26). */
const TRIAL_MS = 60_000;

export interface ShellUpdates {
    /** The folder the page is served from, until the next load. */
    webRoot() : string;
    /** What the bridge host answers the page. */
    updates: AppUpdates;
    /** Loads the page in `window`, a pending release first made active; again after a crash. */
    attach(window: BrowserWindow, url: string) : void;
}

export function createShellUpdates(builtIn: string, isDevelopmentServer: boolean) : ShellUpdates {
    const enabled = !isDevelopmentServer && (app.isPackaged || process.env.CASA_UPDATES === 'on');
    const store = createBundleStore(path.join(app.getPath('userData'), 'bundles'), builtIn);
    const updater = createBundleUpdater({
        store,
        server: SERVER,
        shell: 'electron',
        bridgeLevel: BRIDGE_LEVEL,
        keys: app.isPackaged ? RELEASE_PUBLIC_KEYS : [...RELEASE_PUBLIC_KEYS, DEVELOPMENT_PUBLIC_KEY],
        log: (message) => console.log(message),
    });
    let window: BrowserWindow | undefined;
    let pageUrl = '';
    let trialTimer: NodeJS.Timeout | undefined;
    let onTrial = false;

    /** Loads the page anew; a pending release becomes active first, on trial. */
    function load() : void {
        clearTimeout(trialTimer);
        onTrial = enabled && store.load().trial;
        if (onTrial) {
            trialTimer = setTimeout(() => {
                if (store.goBack()) {
                    console.log('updates: the release did not start within a minute; back to the one before');
                    load();
                }
            }, TRIAL_MS);
        }
        void window?.loadURL(pageUrl);
    }

    const scheduleCheck = (delay: number) : void => {
        setTimeout(() => {
            void updater.check().finally(() => scheduleCheck(CHECK_MS + Math.random() * JITTER_MS));
        }, delay).unref();
    };
    if (enabled) {
        scheduleCheck(FIRST_CHECK_MS);
    }

    const status = () : ReturnType<AppUpdates['status']> => store.status(enabled);

    return {
        // Without updates (a development run), the built-in bundle, whatever was downloaded before.
        webRoot: () => (enabled ? store.webRoot() : builtIn),
        updates: {
            status,
            async check() {
                if (enabled) {
                    await updater.check();
                }

                return status();
            },
            async apply() {
                if (!enabled || !store.pending()) {
                    throw new Error('no update is ready');
                }

                console.log(`updates: the page asked for release ${store.pending()?.build ?? '?'}`);
                // After this answer has gone out: the load replaces the page that asked.
                setImmediate(load);
            },
            ready() {
                clearTimeout(trialTimer);
                onTrial = false;
                store.confirm();
            },
            setChannel(channel) {
                store.setChannel(channel);
                if (enabled) {
                    void updater.check();
                }

                return status();
            },
        },
        attach(target, url) {
            window = target;
            pageUrl = url;
            // A release on trial whose page crashes is loaded again, and goes after a few times
            // (bundle_store.ts). Outside a trial a crash is left as it was before updates.
            target.webContents.on('render-process-gone', (_event, details) => {
                if (onTrial && details.reason !== 'clean-exit') {
                    console.log(`updates: the page's process ended on trial (${details.reason}); loading it again`);
                    load();
                }
            });
            load();
        },
    };
}

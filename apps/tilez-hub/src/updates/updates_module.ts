import { DEVELOPMENT_PUBLIC_KEY, RELEASE_PUBLIC_KEYS } from '@tilez/bridge-node';
import { readJson, sendJson, type HubReleaseNote, type ServiceModule } from '@tilez/server-core';
import { createHubUpdater, type HubUpdater } from './hub_updater.ts';
import { isUpdateChannel, type HubUpdatesStore, type UpdateChannel } from './hub_updates_store.ts';
import { isOlderRelease } from './release_versions.ts';

// Tilez Hub's updates on its admin page (docs/specs/hub-updates.md HU-7 to HU-9): the hub checks Tilez
// Cloud on its own and downloads what it finds; the admin page shows what runs and what is ready,
// with what changed, and installs it on the admin's click, through the launcher (HU-6). Admin tasks,
// in a browser (`browserOnly`), behind the admin password where there is one (hub-pairing HP-2).

/** Tilez Cloud's address, which the shells use too (app-updates QAU-3). */
export const DEFAULT_CLOUD_URL = 'https://cloud.tilezapp.com';
/** A check at start (once the server is up), then every 6 hours with up to 30 minutes of jitter (HU-7). */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
const JITTER_MS = 30 * 60_000;

export interface UpdatesConfig {
    /** CASA_UPDATES=off: no checks (a hub without internet, or one updated only by image). */
    enabled: boolean;
    /** CASA_CLOUD_URL. */
    server: string;
    /** CASA_UPDATES_DEVELOPMENT_KEY=on: releases signed with the development key count, for local tests. */
    developmentKey: boolean;
}

export class UpdatesConfigError extends Error {}

export function readUpdatesConfig(env: Record<string, string | undefined>) : UpdatesConfig {
    const updates = env.CASA_UPDATES ?? 'on';

    if (updates !== 'on' && updates !== 'off') {
        throw new UpdatesConfigError(`CASA_UPDATES must be "on" or "off", not ${JSON.stringify(updates)}`);
    }

    const server = env.CASA_CLOUD_URL ?? DEFAULT_CLOUD_URL;

    if (!/^https?:\/\/[^/]+\/?$/.test(server)) {
        throw new UpdatesConfigError(`CASA_CLOUD_URL must be Tilez Cloud's address, such as ${DEFAULT_CLOUD_URL}, not ${JSON.stringify(server)}`);
    }

    return { enabled: updates === 'on', server, developmentKey: env.CASA_UPDATES_DEVELOPMENT_KEY === 'on' };
}

export interface HubUpdatesOptions {
    store: HubUpdatesStore;
    config: UpdatesConfig;
    /** The running server's version, and its build: a downloaded release's, else the image's own. */
    version: string;
    runningBuild: number;
    runningSource: 'image' | 'downloaded';
    imageLevel: number;
    /** The launcher, to switch through; undefined where the server runs without it (`node main.cjs`). */
    switchServer: (() => void) | undefined;
    log: (message: string) => void;
    fetch?: typeof globalThis.fetch;
}

/** What the admin page shows (HU-9). */
export interface UpdatesStatus {
    enabled: boolean;
    /** Whether Update can switch: the server runs under the image's launcher. */
    canSwitch: boolean;
    running: { version: string; build: number; source: 'image' | 'downloaded' };
    image: { version: string; build: number; level: number };
    ready?: { build: number; version: string; notes: { hub: HubReleaseNote[]; app: HubReleaseNote[] } };
    channel: UpdateChannel;
    lastCheck?: string;
    error?: string;
    newImage?: boolean;
    wentBack?: { build: number; version: string; at: string; why: string };
}

export function createUpdatesModule({ store, config, version, runningBuild, runningSource, imageLevel, switchServer, log, fetch }: HubUpdatesOptions) : ServiceModule {
    const keys = [...RELEASE_PUBLIC_KEYS, ...(config.developmentKey ? [DEVELOPMENT_PUBLIC_KEY] : [])];
    const updater: HubUpdater = createHubUpdater({ store, server: config.server, imageLevel, runningBuild, runningVersion: version, keys, log, ...(fetch ? { fetch } : {}) });
    /** A downloaded release newer than the one that runs: by its build, and never of an older version (issue #48). */
    const isNewer = (release: { build: number; version: string }) : boolean => release.build > runningBuild && !isOlderRelease(release.version, version, runningBuild);
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule(delay: number) : void {
        timer = setTimeout(() => {
            void updater.check().finally(() => schedule(CHECK_EVERY_MS + Math.round(Math.random() * JITTER_MS)));
        }, delay);
        timer.unref();
    }

    if (config.enabled) {
        schedule(FIRST_CHECK_MS);
    }

    function status() : UpdatesStatus {
        const state = store.state();
        const image = store.image();
        const ready = state.ready === undefined ? undefined : store.manifestOf(state.ready);

        return {
            enabled: config.enabled,
            canSwitch: switchServer !== undefined,
            running: { version, build: runningBuild, source: runningSource },
            image: { version: image.version, build: image.build, level: imageLevel },
            ...(ready && isNewer(ready) ? { ready: { build: ready.build, version: ready.version, notes: ready.notes } } : {}),
            channel: state.channel,
            ...(state.lastCheck ? { lastCheck: state.lastCheck } : {}),
            ...(state.error ? { error: state.error } : {}),
            ...(state.newImage ? { newImage: true } : {}),
            ...(state.wentBack ? { wentBack: state.wentBack } : {}),
        };
    }

    const notUnderLauncher = 'This hub can\'t install updates itself. Install the new version the way you installed the hub.';

    return {
        name: 'hub-updates',
        routes: [
            {
                method: 'GET',
                path: '/api/hub/updates',
                permission: 'devices.admin',
                browserOnly: true,
                handle: ({ reply }) => sendJson(reply, 200, status()),
            },
            {
                method: 'POST',
                path: '/api/hub/updates/check',
                permission: 'devices.admin',
                browserOnly: true,
                async handle({ reply }) {
                    if (!config.enabled) {
                        return sendJson(reply, 409, { error: 'Updates are off on this hub (CASA_UPDATES=off).' });
                    }

                    await updater.check();
                    sendJson(reply, 200, status());
                },
            },
            {
                // Installs the ready release (HU-8): the launcher checks it again and starts it, on trial.
                method: 'POST',
                path: '/api/hub/updates/install',
                permission: 'devices.admin',
                browserOnly: true,
                handle({ reply, client }) {
                    const { ready } = store.state();

                    const readyRelease = ready === undefined ? undefined : store.manifestOf(ready);

                    if (ready === undefined || !readyRelease || !isNewer(readyRelease)) {
                        return sendJson(reply, 409, { error: 'No update is ready to install.' });
                    }

                    if (!switchServer) {
                        return sendJson(reply, 409, { error: notUnderLauncher });
                    }

                    store.update((state) => {
                        const next = { ...state, active: ready, trial: ready };

                        if (state.active === undefined) {
                            delete next.previous;
                        } else {
                            next.previous = state.active;
                        }

                        delete next.ready;
                        delete next.wentBack;

                        return next;
                    });
                    log(`updates: "${client?.name}" installed build ${ready}`);
                    sendJson(reply, 202, { switching: true });
                    // After the answer is on its way: the server stops.
                    setTimeout(switchServer, 200);
                },
            },
            {
                // Back to the image's own version (HU-8).
                method: 'POST',
                path: '/api/hub/updates/image',
                permission: 'devices.admin',
                browserOnly: true,
                handle({ reply, client }) {
                    if (store.state().active === undefined) {
                        return sendJson(reply, 409, { error: "This hub runs the image's own version already." });
                    }

                    if (!switchServer) {
                        return sendJson(reply, 409, { error: notUnderLauncher });
                    }

                    store.update((state) => {
                        const next = { ...state };

                        if (state.active !== undefined) {
                            next.previous = state.active;
                        }

                        delete next.active;
                        delete next.trial;

                        return next;
                    });
                    log(`updates: "${client?.name}" went back to the image's own version`);
                    sendJson(reply, 202, { switching: true });
                    setTimeout(switchServer, 200);
                },
            },
            {
                method: 'PUT',
                path: '/api/hub/updates/channel',
                permission: 'devices.admin',
                browserOnly: true,
                async handle({ request, reply, client }) {
                    const body = readJson(request) as { channel?: unknown } | undefined;

                    if (!isUpdateChannel(body?.channel)) {
                        return sendJson(reply, 400, { error: 'The channel is "stable" or "test".' });
                    }

                    const channel = body.channel;

                    store.update((state) => ({ ...state, channel }));
                    log(`updates: "${client?.name}" set the channel to ${channel}`);

                    if (config.enabled) {
                        await updater.check();
                    }

                    sendJson(reply, 200, status());
                },
            },
        ],
        close() {
            clearTimeout(timer);
        },
    };
}

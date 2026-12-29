import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AppUpdateStatus, UpdateChannel } from '@tilez/bridge';
import { parseManifest, type ReleaseManifest } from './release_manifest.ts';

// The bundles a shell keeps (docs/specs/app-updates.md AU-23 to AU-26): its built-in one, and in a
// folder of its own, out of the bridge's `storage` reach, the releases it downloaded:
//   <root>/<build>/          a release, its files and its manifest.json
//   <root>/<build>.partial/  one being downloaded
//   <root>/state.json        which is active, which was before it, which is pending, which went bad
// A pending release becomes active when the page is next loaded, on trial until the page says it
// started; a release that does not is gone back from and never taken again. At most the active,
// the previous and the pending release are kept.

export interface Bundle {
    build: number;
    version: string;
    /** The folder its files are in. */
    dir: string;
    source: 'built-in' | 'downloaded';
    manifest: ReleaseManifest | undefined;
}

interface State {
    /** Undefined: the built-in bundle. */
    active?: number | undefined;
    previous?: number | undefined;
    pending?: number;
    /** The release on trial (AU-26), and how often the page was loaded with it unconfirmed. */
    trial?: number;
    trialLoads?: number;
    bad: number[];
    channel: UpdateChannel;
    lastCheck?: string;
    error?: string;
    storeUpdate?: boolean;
}

/** Loads of an unconfirmed release before it is taken as bad: the page crashed, or the app was ended, before it started. */
const MAX_TRIAL_LOADS = 3;
const MANIFEST = 'manifest.json';

export interface BundleStore {
    /** The folder the page is served from, until the next `load`. */
    webRoot() : string;
    active() : Bundle;
    pending() : Bundle | undefined;
    /** Before each load of the page: a pending release becomes active, on trial. Whether the page loads one on trial. */
    load() : { trial: boolean };
    /** The page said it started: the release on trial is kept. */
    confirm() : void;
    /** The release on trial did not start: back to the one before it, and never this one again. False when none was on trial. */
    goBack() : boolean;
    /** The build a check asks for something newer than: the pending one, else the active one. */
    newestBuild() : number;
    isBad(build: number) : boolean;
    /** Where a file of this hash is already, in a bundle kept, to copy rather than download. */
    findFile(sha256: string) : string | undefined;
    /** An empty folder to download a release into. */
    stagingDir(build: number) : string;
    /** The release staged in `stagingDir(build)`, with its manifest written there, is the pending one. */
    addPending(build: number) : void;
    channel() : UpdateChannel;
    setChannel(channel: UpdateChannel) : void;
    /** What the last check found: when it answered, a store update, or why it failed. */
    recordCheck(result: { at: Date; storeUpdate?: boolean } | { error: string }) : void;
    status(enabled: boolean) : AppUpdateStatus;
}

function readManifest(dir: string) : ReleaseManifest | undefined {
    const file = path.join(dir, MANIFEST);
    if (!existsSync(file)) {
        return undefined;
    }

    const manifest = parseManifest(readFileSync(file));

    return typeof manifest === 'string' ? undefined : manifest;
}

/** `builtIn`: the shell's own bundle, with the manifest its build wrote (a build without one is build 0). */
export function createBundleStore(root: string, builtIn: string) : BundleStore {
    const stateFile = path.join(root, 'state.json');
    const builtInManifest = readManifest(builtIn);
    const builtInBundle: Bundle = { build: builtInManifest?.build ?? 0, version: builtInManifest?.version ?? 'unknown', dir: builtIn, source: 'built-in', manifest: builtInManifest };
    const dirOf = (build: number) : string => path.join(root, String(build));

    function read() : State {
        try {
            return { bad: [], channel: 'stable', ...(JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<State>) };
        } catch {
            return { bad: [], channel: 'stable' };
        }
    }

    let state = read();

    function save() : void {
        mkdirSync(root, { recursive: true });
        const temporary = `${stateFile}~${process.pid}`;
        writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
        renameSync(temporary, stateFile);
    }

    /** A downloaded release, if it is there whole and newer than the built-in bundle. */
    function downloaded(build: number | undefined) : Bundle | undefined {
        if (build === undefined || build <= builtInBundle.build) {
            return undefined;
        }

        const manifest = readManifest(dirOf(build));

        return manifest?.build === build ? { build, version: manifest.version, dir: dirOf(build), source: 'downloaded', manifest } : undefined;
    }

    /** Deletes the folders no part of the state names: older releases, unfinished downloads. */
    function cleanUp() : void {
        const kept = new Set([state.active, state.previous, state.pending].filter((build) => downloaded(build) !== undefined).map(String));
        for (const name of existsSync(root) ? readdirSync(root) : []) {
            if (name !== 'state.json' && !kept.has(name)) {
                rmSync(path.join(root, name), { recursive: true, force: true });
            }
        }
    }

    // A store update with a newer built-in bundle makes the downloaded ones that are not newer useless.
    for (const key of ['active', 'previous', 'pending'] as const) {
        if (state[key] !== undefined && !downloaded(state[key])) {
            delete state[key];
        }
    }
    let served = downloaded(state.active) ?? builtInBundle;

    const store: BundleStore = {
        webRoot: () => served.dir,

        active: () => served,

        pending: () => downloaded(state.pending),

        load() {
            const pending = downloaded(state.pending);
            if (pending && pending.build > served.build && !state.bad.includes(pending.build)) {
                state = { ...state, previous: state.active, active: pending.build, trial: pending.build, trialLoads: 0 };
                delete state.pending;
            }
            if (state.trial !== undefined) {
                state.trialLoads = (state.trialLoads ?? 0) + 1;
                if (state.trialLoads > MAX_TRIAL_LOADS) {
                    store.goBack();
                }
            }

            save();
            cleanUp();
            served = downloaded(state.active) ?? builtInBundle;

            return { trial: state.trial !== undefined };
        },

        confirm() {
            if (state.trial !== undefined) {
                delete state.trial;
                delete state.trialLoads;
                save();
            }
        },

        goBack() {
            if (state.trial === undefined) {
                return false;
            }

            state = { ...state, bad: [...state.bad, state.trial], active: state.previous };
            delete state.previous;
            delete state.trial;
            delete state.trialLoads;
            save();
            cleanUp();
            served = downloaded(state.active) ?? builtInBundle;

            return true;
        },

        newestBuild: () => Math.max(served.build, downloaded(state.pending)?.build ?? 0),

        isBad: (build) => state.bad.includes(build),

        findFile(sha256) {
            for (const bundle of [served, builtInBundle, downloaded(state.pending)]) {
                const file = bundle?.manifest?.files.find((entry) => entry.sha256 === sha256);
                if (bundle && file && existsSync(path.join(bundle.dir, file.path))) {
                    return path.join(bundle.dir, file.path);
                }
            }

            return undefined;
        },

        stagingDir(build) {
            const dir = `${dirOf(build)}.partial`;
            rmSync(dir, { recursive: true, force: true });
            mkdirSync(dir, { recursive: true });

            return dir;
        },

        addPending(build) {
            rmSync(dirOf(build), { recursive: true, force: true });
            renameSync(`${dirOf(build)}.partial`, dirOf(build));
            state = { ...state, pending: build };
            save();
            cleanUp();
        },

        channel: () => state.channel,

        setChannel(channel) {
            state = { ...state, channel };
            save();
        },

        recordCheck(result) {
            if ('error' in result) {
                state = { ...state, error: result.error };
            } else {
                state = { ...state, lastCheck: result.at.toISOString(), storeUpdate: result.storeUpdate === true };
                delete state.error;
            }
            save();
        },

        status(enabled) {
            const pending = downloaded(state.pending);

            return {
                enabled,
                active: { build: served.build, version: served.version, source: served.source },
                ...(pending ? { pending: { build: pending.build, version: pending.version } } : {}),
                channel: state.channel,
                ...(state.lastCheck ? { lastCheck: state.lastCheck } : {}),
                ...(state.error ? { error: state.error } : {}),
                ...(state.storeUpdate ? { storeUpdate: true } : {}),
            };
        },
    };

    return store;
}

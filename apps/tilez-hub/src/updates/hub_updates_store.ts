import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseHubManifest, renameFileSync, type HubManifest } from '@tilez/server-core';
import type { EarlyEnds } from './early_end.ts';

// What a Tilez Hub keeps of its updates (docs/specs/hub-updates.md HU-6 to HU-8), in the data folder,
// shared by the launcher (which runs a release) and the server (which downloads one and asks to switch):
//   <data>/updates/<build>/          a release: manifest.json, manifest.sig, server/…, www/…
//   <data>/updates/<build>.partial/  one being downloaded
//   <data>/updates/state.json        which runs, which ran before it, which is ready, which went bad
// The image's own release is its files beside the launcher, described by its hub-manifest.json, which
// the image's build wrote (unsigned: the image is what the owner installed).

export type UpdateChannel = 'stable' | 'test';

export interface UpdatesState {
    /** The downloaded release that runs; undefined: the image's own. */
    active?: number;
    /** The one that ran before it, to go back to (HU-8); undefined: the image's own. */
    previous?: number;
    /** The active one, on trial until it says it is ready. */
    trial?: number;
    /** Downloaded and checked, waiting for the admin's click (HU-7). */
    ready?: number;
    /** Never taken again. */
    bad: number[];
    channel: UpdateChannel;
    lastCheck?: string;
    /** Why the last check, download or switch failed. */
    error?: string;
    /** The channel has a newer release than this image takes (HU-4). */
    newImage?: boolean;
    /** The last release given up, and when (HU-8), for the admin page. */
    wentBack?: { build: number; version: string; at: string; why: string };
    /** The active release's early ends in a row, since it was kept (HU-8, early_end.ts). */
    earlyEnds?: EarlyEnds;
}

/** The image's own release: its build and version, and its files' hashes to copy from rather than download. */
export interface ImageRelease {
    build: number;
    version: string;
    manifest: HubManifest | undefined;
}

export interface HubUpdatesStore {
    state() : UpdatesState;
    /** Changes the state as `change` says, from what is on disk now (the launcher and the server both write it). */
    update(change: (state: UpdatesState) => UpdatesState) : UpdatesState;
    releaseDir(build: number) : string;
    /** An empty folder to download a release into. */
    stagingDir(build: number) : string;
    /** The release staged in `stagingDir(build)`, its manifest and signature written there, is ready (HU-7). */
    finishStaging(build: number) : void;
    /** A downloaded release's manifest, read without its signature: for the admin page, not for running it. */
    manifestOf(build: number) : HubManifest | undefined;
    image() : ImageRelease;
    /** Where a file of this hash is already, in the image or a release kept, to copy rather than download. */
    findFile(sha256: string) : string | undefined;
}

const STATE = 'state.json';

export function isUpdateChannel(value: unknown) : value is UpdateChannel {
    return value === 'stable' || value === 'test';
}

function parseEarlyEnds(value: unknown) : EarlyEnds | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }

    const { build, count } = value as Record<string, unknown>;
    const isPositive = (entry: unknown) : entry is number => typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0;

    return isPositive(build) && isPositive(count) ? { build, count } : undefined;
}

function parseState(text: string) : UpdatesState {
    const value = JSON.parse(text) as Partial<UpdatesState>;
    const build = (entry: unknown) : number | undefined => (typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0 ? entry : undefined);
    const active = build(value.active);
    const previous = build(value.previous);
    const trial = build(value.trial);
    const ready = build(value.ready);
    const earlyEnds = parseEarlyEnds(value.earlyEnds);

    return {
        ...(active === undefined ? {} : { active }),
        ...(previous === undefined ? {} : { previous }),
        ...(trial === undefined ? {} : { trial }),
        ...(ready === undefined ? {} : { ready }),
        bad: Array.isArray(value.bad) ? value.bad.filter((entry): entry is number => build(entry) !== undefined) : [],
        channel: isUpdateChannel(value.channel) ? value.channel : 'stable',
        ...(typeof value.lastCheck === 'string' ? { lastCheck: value.lastCheck } : {}),
        ...(typeof value.error === 'string' ? { error: value.error } : {}),
        ...(value.newImage === true ? { newImage: true } : {}),
        ...(value.wentBack && typeof value.wentBack === 'object' ? { wentBack: value.wentBack } : {}),
        ...(earlyEnds === undefined ? {} : { earlyEnds }),
    };
}

/**
 * `imageDir`: the launcher's folder, with the server's files and hub-manifest.json; `imageWebRoot`: the
 * image's app (its `www/`).
 */
export function createHubUpdatesStore(dataDir: string, imageDir: string, imageWebRoot: string, imageVersion: string) : HubUpdatesStore {
    const root = path.join(dataDir, 'updates');
    const stateFile = path.join(root, STATE);
    const releaseDir = (build: number) : string => path.join(root, String(build));

    function state() : UpdatesState {
        if (!existsSync(stateFile)) {
            return { bad: [], channel: 'stable' };
        }

        try {
            return parseState(readFileSync(stateFile, 'utf8'));
        } catch {
            return { bad: [], channel: 'stable' };
        }
    }

    function write(value: UpdatesState) : void {
        mkdirSync(root, { recursive: true, mode: 0o700 });

        const temporary = `${stateFile}~${process.pid}`;

        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
        renameFileSync(temporary, stateFile);
    }

    function manifestIn(dir: string) : HubManifest | undefined {
        const file = path.join(dir, 'manifest.json');

        if (!existsSync(file)) {
            return undefined;
        }

        const manifest = parseHubManifest(readFileSync(file));

        return typeof manifest === 'string' ? undefined : manifest;
    }

    function image() : ImageRelease {
        const file = path.join(imageDir, 'hub-manifest.json');
        const manifest = existsSync(file) ? parseHubManifest(readFileSync(file)) : undefined;

        return typeof manifest === 'object' ? { build: manifest.build, version: manifest.version, manifest } : { build: 0, version: imageVersion, manifest: undefined };
    }

    /** Keeps the active, the previous and the ready release, and nothing else. */
    function prune(current: UpdatesState) : void {
        const kept = new Set([current.active, current.previous, current.ready].filter((build): build is number => build !== undefined).map(String));

        for (const name of existsSync(root) ? readdirSync(root) : []) {
            if (name !== STATE && !name.includes('~') && !kept.has(name)) {
                rmSync(path.join(root, name), { recursive: true, force: true });
            }
        }
    }

    return {
        state,

        update(change) {
            const next = change(state());

            write(next);

            return next;
        },

        releaseDir,

        stagingDir(build) {
            const dir = `${releaseDir(build)}.partial`;

            rmSync(dir, { recursive: true, force: true });
            mkdirSync(dir, { recursive: true, mode: 0o700 });

            return dir;
        },

        finishStaging(build) {
            rmSync(releaseDir(build), { recursive: true, force: true });
            renameSync(`${releaseDir(build)}.partial`, releaseDir(build));

            const current = state();
            const next: UpdatesState = { ...current, ready: build };

            delete next.error;
            write(next);
            prune(next);
        },

        manifestOf: (build) => manifestIn(releaseDir(build)),

        image,

        findFile(sha256) {
            const own = image().manifest?.files.find((file) => file.sha256 === sha256);

            if (own) {
                const relative = own.path.split('/').slice(1);
                const candidate = own.path.startsWith('server/') ? path.join(imageDir, ...relative) : path.join(imageWebRoot, ...relative);

                if (existsSync(candidate)) {
                    return candidate;
                }
            }

            const current = state();

            for (const build of [current.active, current.ready, current.previous]) {
                const found = build === undefined ? undefined : manifestIn(releaseDir(build))?.files.find((file) => file.sha256 === sha256);
                const candidate = found ? path.join(releaseDir(build!), ...found.path.split('/')) : undefined;

                if (candidate && existsSync(candidate)) {
                    return candidate;
                }
            }

            return undefined;
        },
    };
}

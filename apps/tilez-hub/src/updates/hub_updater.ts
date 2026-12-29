import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isSignedWith, parseHubManifest, sha256Of } from '@tilez/server-core';
import type { HubUpdatesStore, UpdatesState } from './hub_updates_store.ts';
import { isOlderRelease } from './release_versions.ts';

// Asks Tilez Cloud for the newest hub release this image takes, and downloads it as the ready one
// (docs/specs/hub-updates.md HU-7): the signature first, then the manifest; only the files the hub has
// nowhere yet are downloaded, each checked against its size and hash. A check that fails leaves
// everything as it was, and says why in the state. The release waits for the admin's click (HU-2).

export interface HubUpdaterOptions {
    store: HubUpdatesStore;
    /** Tilez Cloud's address, `https://cloud.tilezapp.com`. */
    server: string;
    /** The image's level (HU-4). */
    imageLevel: number;
    /** The build that runs now: a downloaded release's, or the image's own. */
    runningBuild: number;
    /** Its version: an older release is never taken, whatever its build (issue #48, release_versions.ts). */
    runningVersion: string;
    /** The public keys a release must be signed with. */
    keys: readonly string[];
    fetch?: typeof globalThis.fetch;
    log?: (message: string) => void;
    now?: () => Date;
}

export interface HubUpdater {
    /** One check at a time: a check asked for while one runs waits for that one. */
    check() : Promise<void>;
}

interface LatestAnswer {
    release?: { build: number; version: string; manifest: string; signature: string };
    newImage?: boolean;
}

/** How long a check waits for Tilez Cloud's answer, and a file of a release to come. */
const CHECK_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 120_000;

/** A request that gives up after `ms`, saying so in words. */
async function fetchWithin(fetcher: typeof globalThis.fetch, url: URL, ms: number) : Promise<Response> {
    try {
        return await fetcher(url, { signal: AbortSignal.timeout(ms) });
    } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            throw new Error(`Tilez Cloud did not answer within ${Math.round(ms / 1000)} seconds`, { cause: error });
        }

        throw error;
    }
}

export function createHubUpdater({ store, server, imageLevel, runningBuild, runningVersion, keys, fetch = globalThis.fetch, log = () => undefined, now = () => new Date() }: HubUpdaterOptions) : HubUpdater {
    let running: Promise<void> | undefined;

    async function download(sha256: string) : Promise<Uint8Array> {
        const response = await fetchWithin(fetch, new URL(`/api/app/files/${sha256}`, server), FILE_TIMEOUT_MS);

        if (!response.ok) {
            throw new Error(`Tilez Cloud answered ${response.status} for a file of the release`);
        }

        return new Uint8Array(await response.arrayBuffer());
    }

    async function checkOnce() : Promise<void> {
        const state = store.state();
        const newest = Math.max(runningBuild, state.active ?? 0, state.ready ?? 0);
        const url = new URL('/api/hub/latest', server);

        url.searchParams.set('channel', state.channel);
        url.searchParams.set('imageLevel', String(imageLevel));
        url.searchParams.set('build', String(newest));

        const response = await fetchWithin(fetch, url, CHECK_TIMEOUT_MS);

        if (!response.ok) {
            throw new Error(`Tilez Cloud answered ${response.status}`);
        }

        const answer = (await response.json()) as LatestAnswer;

        store.update((current) => {
            const next: UpdatesState = { ...current, lastCheck: now().toISOString() };

            delete next.error;

            if (answer.newImage === true) {
                next.newImage = true;
            } else {
                delete next.newImage;
            }

            return next;
        });

        const offered = answer.release;

        if (!offered || offered.build <= newest || store.state().bad.includes(offered.build) || isOlderRelease(offered.version, runningVersion, runningBuild)) {
            return;
        }

        const bytes = Buffer.from(offered.manifest, 'base64');

        if (!isSignedWith(bytes, offered.signature, keys)) {
            throw new Error(`build ${offered.build} is not signed with a key this hub takes`);
        }

        const manifest = parseHubManifest(bytes);

        if (typeof manifest === 'string') {
            throw new Error(`build ${offered.build}: ${manifest}`);
        }

        if (manifest.build !== offered.build || manifest.imageLevel > imageLevel) {
            throw new Error(`build ${offered.build} is not the release it was said to be, or needs a newer image`);
        }

        const dir = store.stagingDir(manifest.build);
        let downloaded = 0;

        for (const file of manifest.files) {
            const target = path.join(dir, ...file.path.split('/'));
            const found = store.findFile(file.sha256);

            mkdirSync(path.dirname(target), { recursive: true });

            if (found) {
                copyFileSync(found, target);
                continue;
            }

            const content = await download(file.sha256);

            if (content.length !== file.size || sha256Of(content) !== file.sha256) {
                throw new Error(`${file.path} of build ${manifest.build} is not the file the release names`);
            }

            writeFileSync(target, content);
            downloaded++;
        }

        writeFileSync(path.join(dir, 'manifest.sig'), offered.signature);
        // The manifest last: a folder without it is not a release.
        writeFileSync(path.join(dir, 'manifest.json'), bytes);
        store.finishStaging(manifest.build);
        log(`updates: build ${manifest.build} (${manifest.version}) is ready to install: ${downloaded} of ${manifest.files.length} files downloaded`);
    }

    return {
        check() {
            running ??= checkOnce()
                .catch((error: unknown) => {
                    const why = error instanceof Error ? error.message : String(error);

                    log(`updates: the check failed: ${why}`);
                    store.update((current) => ({ ...current, lastCheck: now().toISOString(), error: why }));
                })
                .finally(() => {
                    running = undefined;
                });

            return running;
        },
    };
}

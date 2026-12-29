import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BundleStore } from './bundle_store.ts';
import { isSigned, parseManifest } from './release_manifest.ts';

// Asks tilez-cloud for the newest release this shell's bridge takes, and downloads it as the pending
// release (docs/specs/app-updates.md AU-21, AU-22): the signature first, then the manifest; only
// the files no bundle kept has already are downloaded, each checked against its size and hash. A
// check that fails leaves everything as it was, and says why in the status. Never from the page:
// the page cannot make the shell run code it wrote.

export interface BundleUpdaterOptions {
    store: BundleStore;
    /** tilez-cloud's address, `https://cloud.tilezapp.com`. */
    server: string;
    shell: 'electron' | 'android' | 'ios';
    bridgeLevel: number;
    /** The public keys a release must be signed with. */
    keys: readonly string[];
    fetch?: typeof globalThis.fetch;
    log?: (message: string) => void;
    now?: () => Date;
}

export interface BundleUpdater {
    /** One check at a time: a check asked for while one runs waits for that one. */
    check() : Promise<void>;
}

interface LatestAnswer {
    release?: { build: number; version: string; manifest: string; signature: string };
    storeUpdate?: boolean;
}

const sha256 = (bytes: Uint8Array) : string => createHash('sha256').update(bytes).digest('hex');

/** How long a check waits for tilez-cloud's answer, and a file of a release to come (2026-11-10: a check that hung showed nothing). */
const CHECK_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 120_000;

/** A request that gives up after `ms`, saying so in words. */
async function fetchWithin(fetcher: typeof globalThis.fetch, url: URL, ms: number) : Promise<Response> {
    try {
        return await fetcher(url, { signal: AbortSignal.timeout(ms) });
    } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            throw new Error(`tilez-cloud did not answer within ${Math.round(ms / 1000)} seconds`, { cause: error });
        }

        throw error;
    }
}

export function createBundleUpdater({ store, server, shell, bridgeLevel, keys, fetch = globalThis.fetch, log = () => undefined, now = () => new Date() }: BundleUpdaterOptions) : BundleUpdater {
    let running: Promise<void> | undefined;

    async function download(sha: string) : Promise<Uint8Array> {
        const response = await fetchWithin(fetch, new URL(`/api/app/files/${sha}`, server), FILE_TIMEOUT_MS);
        if (!response.ok) {
            throw new Error(`tilez-cloud answered ${response.status} for a file of the release`);
        }

        return new Uint8Array(await response.arrayBuffer());
    }

    async function run() : Promise<void> {
        const have = store.newestBuild();
        const query = new URLSearchParams({ channel: store.channel(), bridgeLevel: String(bridgeLevel), build: String(have), shell });
        const response = await fetchWithin(fetch, new URL(`/api/app/latest?${query}`, server), CHECK_TIMEOUT_MS);
        if (!response.ok) {
            throw new Error(`tilez-cloud answered ${response.status}`);
        }

        const answer = (await response.json()) as LatestAnswer;
        store.recordCheck({ at: now(), ...(answer.storeUpdate ? { storeUpdate: true } : {}) });
        const release = answer.release;
        if (!release) {
            return;
        }

        const bytes = Buffer.from(release.manifest, 'base64');
        if (!isSigned(bytes, release.signature, keys)) {
            throw new Error(`release ${release.build} is not signed with a key this app takes`);
        }

        const manifest = parseManifest(bytes);
        if (typeof manifest === 'string') {
            throw new Error(`release ${release.build}: ${manifest}`);
        }
        if (manifest.bridgeLevel > bridgeLevel || manifest.build <= have || store.isBad(manifest.build)) {
            return;
        }

        const dir = store.stagingDir(manifest.build);
        let downloaded = 0;
        for (const file of manifest.files) {
            const target = path.join(dir, ...file.path.split('/'));
            mkdirSync(path.dirname(target), { recursive: true });
            const kept = store.findFile(file.sha256);
            if (kept) {
                copyFileSync(kept, target);
                continue;
            }

            const data = await download(file.sha256);
            if (data.length !== file.size || sha256(data) !== file.sha256) {
                throw new Error(`release ${manifest.build}: ${file.path} is not the file its manifest names`);
            }

            writeFileSync(target, data);
            downloaded++;
        }

        writeFileSync(path.join(dir, 'manifest.json'), bytes);
        store.addPending(manifest.build);
        log(`updates: release ${manifest.build} (${manifest.version}) is ready, ${downloaded} of ${manifest.files.length} files downloaded`);
    }

    return {
        check() {
            running ??= run()
                .catch((error: unknown) => {
                    const message = error instanceof Error ? error.message : String(error);
                    store.recordCheck({ error: message });
                    log(`updates: the check failed: ${message}`);
                })
                .finally(() => {
                    running = undefined;
                });

            return running;
        },
    };
}

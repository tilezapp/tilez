import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

// A Tilez Hub release (docs/specs/hub-updates.md HU-3 to HU-5, HU-11): the hub's server and the app it
// serves, built from one commit, under one signed manifest. tilez-cloud keeps and serves them;
// tilez-hub downloads them and its launcher runs them. Both check the signature against the release
// keys first, then the fields and the paths; the hub checks every file's hash too, before it runs one.

export interface HubReleaseFile {
    /** Under `server/` (the server's .cjs files) or `www/` (the app). */
    path: string;
    size: number;
    sha256: string;
}

/** A version's release notes, as the admin page shows them (HU-9). */
export interface HubReleaseNote {
    version: string;
    items: string[];
}

export interface HubManifest {
    format: 1;
    kind: 'hub';
    version: string;
    build: number;
    /** What it needs of the image: its Node and its launcher (HU-4). */
    imageLevel: number;
    schemaVersion: number;
    created: string;
    files: HubReleaseFile[];
    /** The hub's and the app's notes of the release's versions, newest first, without issue numbers. */
    notes: { hub: HubReleaseNote[]; app: HubReleaseNote[] };
}

/** The server's entry and the app's, which every hub release has. */
export const HUB_SERVER_ENTRY = 'server/main.cjs';
export const HUB_APP_ENTRY = 'www/index.html';

const SHA256 = /^[0-9a-f]{64}$/;
/** Plain segments: no `..`, no root, no backslash. */
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const MAX_FILES = 1000;
const MAX_NOTES = 200;
const MAX_NOTE_LENGTH = 1000;

const isCount = (value: unknown, least: number) : value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= least;

export function isSafeReleasePath(value: string) : boolean {
    return value.length <= 200 && value.split('/').every((segment) => SEGMENT.test(segment) && segment !== '.' && segment !== '..');
}

/** Whether `signature` (base64 of a DER ECDSA signature) is one of `keys` (base64 of SPKI) over `bytes`. */
export function isSignedWith(bytes: Uint8Array, signature: string, keys: readonly string[]) : boolean {
    const signed = Buffer.from(signature, 'base64');

    return keys.some((key) => {
        try {
            return verify('sha256', bytes, createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), signed);
        } catch {
            return false;
        }
    });
}

function notesOf(value: unknown) : HubReleaseNote[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_NOTES) {
        return undefined;
    }

    const notes: HubReleaseNote[] = [];

    for (const entry of value as unknown[]) {
        const { version, items } = (entry ?? {}) as Partial<HubReleaseNote>;

        if (typeof version !== 'string' || version.length > 40 || !Array.isArray(items) || items.length > MAX_NOTES || !items.every((item) => typeof item === 'string' && item.length <= MAX_NOTE_LENGTH)) {
            return undefined;
        }

        notes.push({ version, items: [...items] });
    }

    return notes;
}

/** The hub manifest in `bytes`, or why it is not one. */
export function parseHubManifest(bytes: Uint8Array) : HubManifest | string {
    let value: Partial<HubManifest>;

    try {
        value = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<HubManifest>;
    } catch {
        return 'The manifest is not JSON.';
    }

    if (value.format !== 1 || value.kind !== 'hub') {
        return 'The manifest is not a hub release of format 1.';
    }

    if (typeof value.version !== 'string' || value.version === '' || value.version.length > 80 || !isCount(value.build, 1) || !isCount(value.imageLevel, 1) || !isCount(value.schemaVersion, 1) || typeof value.created !== 'string') {
        return 'The manifest needs a version, a build and image level above 0, a schema version and a date.';
    }

    if (!Array.isArray(value.files) || value.files.length > MAX_FILES) {
        return 'The manifest\'s files are not as they should be.';
    }

    const paths = new Set<string>();

    for (const file of value.files as unknown[]) {
        const { path: filePath, size, sha256 } = (file ?? {}) as Partial<HubReleaseFile>;
        const isUnder = typeof filePath === 'string' && (filePath.startsWith('server/') || filePath.startsWith('www/'));

        if (!isUnder || !isSafeReleasePath(filePath) || paths.has(filePath) || !isCount(size, 0) || typeof sha256 !== 'string' || !SHA256.test(sha256)) {
            return `A file of the manifest is not as it should be: ${typeof filePath === 'string' ? filePath : '?'}.`;
        }

        paths.add(filePath);
    }

    if (!paths.has(HUB_SERVER_ENTRY) || !paths.has(HUB_APP_ENTRY)) {
        return `The manifest has no ${HUB_SERVER_ENTRY} or no ${HUB_APP_ENTRY}.`;
    }

    const notes = value.notes as Partial<HubManifest['notes']> | undefined;
    const hub = notesOf(notes?.hub ?? []);
    const app = notesOf(notes?.app ?? []);

    if (!hub || !app) {
        return 'The manifest\'s notes are not as they should be.';
    }

    return { ...(value as HubManifest), notes: { hub, app } };
}

export const sha256Of = (bytes: Uint8Array) : string => createHash('sha256').update(bytes).digest('hex');

/**
 * Why the release in `dir` (its `manifest.json` and `manifest.sig` beside its files) is not one to run,
 * or the manifest when it is: signed with one of `keys`, and every file there with its size and hash
 * (HU-11). Reads every file: for the launcher's start and switch, not for every request.
 */
export function checkHubReleaseDir(dir: string, keys: readonly string[]) : HubManifest | string {
    const manifestFile = path.join(dir, 'manifest.json');
    const signatureFile = path.join(dir, 'manifest.sig');

    if (!existsSync(manifestFile) || !existsSync(signatureFile)) {
        return 'Its manifest or signature is missing.';
    }

    const bytes = readFileSync(manifestFile);

    if (!isSignedWith(bytes, readFileSync(signatureFile, 'utf8').trim(), keys)) {
        return 'It is not signed with a key this hub takes.';
    }

    const manifest = parseHubManifest(bytes);

    if (typeof manifest === 'string') {
        return manifest;
    }

    for (const file of manifest.files) {
        const name = path.join(dir, ...file.path.split('/'));

        if (!existsSync(name) || statSync(name).size !== file.size || sha256Of(readFileSync(name)) !== file.sha256) {
            return `Its file ${file.path} is missing or not the one it names.`;
        }
    }

    return manifest;
}

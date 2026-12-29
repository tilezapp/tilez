import { createPublicKey, verify } from 'node:crypto';

// A release of the app as a shell takes it (docs/specs/app-updates.md AU-10, AU-11, AU-22): its
// manifest's exact bytes, checked against the public keys below before anything else is read, and
// then its fields and paths. Tilez Cloud checks the same when a release is published; the shells check
// again, since they trust only the key, not the server. The keys here, in Tilez Cloud's copy and in the
// iOS and Android shells must be the same (test/updates/release_keys.test.ts).

/**
 * The public keys releases are signed with (AU-12), as base64 of their SubjectPublicKeyInfo. The
 * release key's private half is the release workflow's secret (the owner made it, 2026-11-03); the
 * development key's private half is in the repository (scripts/bundle-keys/development.json), so a shell takes it only in a debug build.
 */
export const RELEASE_PUBLIC_KEYS: readonly string[] = ['MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcmFVqDnpeMNf+8dzEmDLKewHwCv7XLUEBUcSoIDPJC0zLqgZQg9pyLZ1ESwX62C+TQieasgZP5x9j6uBMCZHQg=='];
export const DEVELOPMENT_PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEYU+Cx/SmtrIExK5GC0NXB/VNLsIEOoekIoa9KglIOFQi3f/lMn3bqQgwDXpk3Tz79xTAlkRbjWi8c3ADTmvxTA==';

export interface ReleaseFile {
    path: string;
    size: number;
    sha256: string;
}

export interface ReleaseManifest {
    format: 1;
    version: string;
    build: number;
    bridgeLevel: number;
    schemaVersion: number;
    created: string;
    entry: 'index.html';
    files: ReleaseFile[];
}

const SHA256 = /^[0-9a-f]{64}$/;
/** Plain segments, as the shells serve them: no `..`, no root, no backslash (AU-22). */
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const MAX_FILES = 1000;

const isCount = (value: unknown, least: number) : value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= least;

export function isSafePath(value: string) : boolean {
    return value.length <= 200 && value.split('/').every((segment) => SEGMENT.test(segment) && segment !== '.' && segment !== '..');
}

/** Whether `signature` (base64 of a DER ECDSA signature) is one of `keys` over `bytes`. */
export function isSigned(bytes: Uint8Array, signature: string, keys: readonly string[]) : boolean {
    const signed = Buffer.from(signature, 'base64');

    return keys.some((key) => {
        try {
            return verify('sha256', bytes, createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), signed);
        } catch {
            return false;
        }
    });
}

/** The manifest in `bytes`, or why it is not one. */
export function parseManifest(bytes: Uint8Array) : ReleaseManifest | string {
    let value: Partial<ReleaseManifest>;
    try {
        value = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<ReleaseManifest>;
    } catch {
        return 'The manifest is not JSON.';
    }

    if (value.format !== 1) {
        return 'The manifest is not of format 1.';
    }
    if (typeof value.version !== 'string' || value.version === '' || !isCount(value.build, 1) || !isCount(value.bridgeLevel, 1) || !isCount(value.schemaVersion, 1) || typeof value.created !== 'string') {
        return 'The manifest needs a version, a build and bridge level above 0, a schema version and a date.';
    }
    if (value.entry !== 'index.html' || !Array.isArray(value.files) || value.files.length > MAX_FILES) {
        return 'The manifest\'s entry or files are not as they should be.';
    }

    const paths = new Set<string>();
    for (const file of value.files as unknown[]) {
        const { path, size, sha256 } = (file ?? {}) as Partial<ReleaseFile>;
        if (typeof path !== 'string' || !isSafePath(path) || paths.has(path) || !isCount(size, 0) || typeof sha256 !== 'string' || !SHA256.test(sha256)) {
            return `A file of the manifest is not as it should be: ${typeof path === 'string' ? path : '?'}.`;
        }
        paths.add(path);
    }
    if (!paths.has('index.html')) {
        return 'The manifest has no index.html.';
    }

    return value as ReleaseManifest;
}

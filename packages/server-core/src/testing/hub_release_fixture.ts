import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256Of, type HubManifest } from '../updates/hub_release.ts';

// Hub releases for tests (docs/specs/hub-updates.md HU-3): a server and an app of a few bytes, signed
// with a key made for the test. For the tests of tilez-cloud and tilez-hub (@tilez/server-core/testing/hub-release).

export interface HubKeyPair {
    privateKey: KeyObject;
    /** Base64 of its SubjectPublicKeyInfo, as the release keys are kept. */
    publicKey: string;
}

export function hubKeyPair() : HubKeyPair {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });

    return { privateKey, publicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64') };
}

export interface MadeHubRelease {
    manifest: Buffer;
    signature: string;
    /** Its files by path (`server/main.cjs`, `www/index.html`). */
    files: Map<string, Buffer>;
    parsed: HubManifest;
}

export interface HubReleaseShape {
    imageLevel?: number;
    /** The server's main file; a script that says it is ready by default. */
    main?: string;
    /** Another file, for releases that share some and not others. */
    chunk?: string;
    notes?: HubManifest['notes'];
}

/** A server that says it is ready to its launcher and stays up, as a hub's main.cjs does. */
export const READY_SERVER = "process.send?.({ type: 'ready' }); setInterval(() => undefined, 1000);\n";

/** A hub release of `build`, signed with `privateKey`. */
export function makeHubRelease(build: number, privateKey: KeyObject, shape: HubReleaseShape = {}) : MadeHubRelease {
    const files = new Map<string, Buffer>([
        ['server/main.cjs', Buffer.from(shape.main ?? READY_SERVER)],
        ['server/chunk.cjs', Buffer.from(shape.chunk ?? `// build ${build}\n`)],
        ['www/index.html', Buffer.from(`<!doctype html><title>Tilez ${build}</title>`)],
        ['www/assets/index-abc.js', Buffer.from('console.log("app");'.repeat(20))],
    ]);
    const parsed: HubManifest = {
        format: 1,
        kind: 'hub',
        version: `1.0.4.1114${build % 10}+abcdef1`,
        build,
        imageLevel: shape.imageLevel ?? 1,
        schemaVersion: 4,
        created: '2026-11-13T12:00:00Z',
        files: [...files].map(([filePath, bytes]) => ({ path: filePath, size: bytes.length, sha256: sha256Of(bytes) })),
        notes: shape.notes ?? { hub: [{ version: `1.0.4.1114${build % 10}`, items: [`**New:** build ${build}.`] }], app: [] },
    };
    const manifest = Buffer.from(JSON.stringify(parsed));

    return { manifest, signature: sign('sha256', manifest, privateKey).toString('base64'), files, parsed };
}

/** Writes a release into `dir` as a hub keeps it: its files, manifest.json and manifest.sig. */
export function writeHubRelease(dir: string, made: MadeHubRelease) : void {
    for (const [filePath, bytes] of made.files) {
        const target = path.join(dir, ...filePath.split('/'));

        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
    }

    writeFileSync(path.join(dir, 'manifest.sig'), made.signature);
    writeFileSync(path.join(dir, 'manifest.json'), made.manifest);
}

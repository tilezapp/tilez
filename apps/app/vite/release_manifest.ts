import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

// The release manifest (docs/specs/app-updates.md AU-10, AU-13): every file of a build but the
// source maps, with its size and SHA-256, and the build number, the bridge level and the dashboard
// schema it was built with. Every build writes it as `manifest.json` in its output, so that a shell
// knows what it ships with, and a release can be signed and published from it.

export const MANIFEST_FILE = 'manifest.json';
export const SIGNATURE_FILE = 'manifest.sig';

export interface ReleaseFile {
    /** Relative to the build's root, with `/`. */
    path: string;
    size: number;
    sha256: string;
}

export interface ReleaseInfo {
    /** As the app shows it: `0.27.0+1a2b3c4`. */
    version: string;
    /** Orders releases: the commits on `main` up to this one; 0 for a build that cannot count them. */
    build: number;
    bridgeLevel: number;
    schemaVersion: number;
    /** When the commit was made, so that a build of the same commit gives the same manifest. */
    created: string;
}

export interface ReleaseManifest extends ReleaseInfo {
    format: 1;
    entry: 'index.html';
    files: ReleaseFile[];
}

/** The files of the build in `root`, by path: all but the source maps and the manifest and its signature. */
export function releaseFiles(root: string) : ReleaseFile[] {
    const files: ReleaseFile[] = [];
    const walk = (folder: string) : void => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }

            const relative = path.relative(root, full).split(path.sep).join('/');
            // Nor its signature, which scripts/bundle-release.mjs writes beside it.
            if (relative === MANIFEST_FILE || relative === SIGNATURE_FILE || relative.endsWith('.map')) {
                continue;
            }

            const data = readFileSync(full);
            files.push({ path: relative, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
        }
    };
    walk(root);

    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function releaseManifest(info: ReleaseInfo, files: ReleaseFile[]) : ReleaseManifest {
    return { format: 1, ...info, entry: 'index.html', files };
}

/** Writes the manifest into the build's output once everything else is written. */
export function releaseManifestPlugin(info: ReleaseInfo) : Plugin {
    let outDir = '';

    return {
        name: 'casa-release-manifest',
        apply: 'build',
        configResolved(config: ResolvedConfig) {
            outDir = path.resolve(config.root, config.build.outDir);
        },
        closeBundle() {
            const manifest = releaseManifest(info, releaseFiles(outDir));
            writeFileSync(path.join(outDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
        },
    };
}

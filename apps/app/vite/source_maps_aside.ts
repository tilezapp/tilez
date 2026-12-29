import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

// The source maps hold the app's source, comments and all. They are built (for our own debugging:
// DevTools takes one added by hand), but moved out of the build's output once it is written, so
// that nothing that copies it ships them: the shells' bundles, the hub's image, the servers, the
// releases (the owner, 2026-11-06). The scripts carry no `sourceMappingURL` (`sourcemap: 'hidden'`).

/** Moves every `.map` under `root` to the same place under `aside`, which is emptied first. */
export function moveSourceMaps(root: string, aside: string) : number {
    rmSync(aside, { recursive: true, force: true });

    let moved = 0;
    const walk = (folder: string) : void => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);

            if (entry.isDirectory()) {
                walk(full);
                continue;
            }

            if (!entry.name.endsWith('.map')) {
                continue;
            }

            const target = path.join(aside, path.relative(root, full));

            mkdirSync(path.dirname(target), { recursive: true });
            renameSync(full, target);
            moved += 1;
        }
    };
    walk(root);

    return moved;
}

/** Moves the maps out of the build's output into `aside` (relative to the project's root). */
export function sourceMapsAsidePlugin(aside: string) : Plugin {
    let outDir = '';
    let asideDir = '';

    return {
        name: 'casa-source-maps-aside',
        apply: 'build',
        configResolved(config: ResolvedConfig) {
            outDir = path.resolve(config.root, config.build.outDir);
            asideDir = path.resolve(config.root, aside);
        },
        closeBundle() {
            moveSourceMaps(outDir, asideDir);
        },
    };
}

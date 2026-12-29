import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

// The icons a build draws with. The code comes with Font Awesome Free. The official builds use Font
// Awesome Pro, whose license keeps it out of a public repository: its files are in private/icons, which
// only the private repository has. Where they are, this plugin puts them in the place of the free set's
// modules (packages/tiles/src/view/icon_sets), and the free set is not in the build at all.
//
// CASA_ICONS says which are wanted: `pro` fails without them (the release workflows, so that no release
// goes out with the free ones unnoticed), `free` leaves them out (to see what the public code shows);
// not set, or empty, takes them when they are there.

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const PRO_FOLDER = path.join(REPOSITORY, 'private', 'icons');
const SET_MODULE = /^\.\/icon_sets\/(regular|light)\.ts$/;

/** The folder with the Pro icons for what `wanted` (CASA_ICONS) says, or undefined for the free set. */
export function proIconsFolder(wanted: string | undefined, folder = PRO_FOLDER) : string | undefined {
    if (wanted && wanted !== 'pro' && wanted !== 'free') {
        throw new Error(`CASA_ICONS is "pro", "free" or not set, not "${wanted}".`);
    }

    if (wanted === 'free') {
        return undefined;
    }

    const isComplete = ['regular', 'light'].every((style) => existsSync(path.join(folder, `${style}_icons.json`)));
    if (wanted === 'pro' && !isComplete) {
        throw new Error(`CASA_ICONS is "pro", but the Font Awesome Pro icons are not in ${folder}.`);
    }

    return isComplete ? folder : undefined;
}

/** Draws with Font Awesome Pro where its files are (see above). */
export function iconSetPlugin(wanted = process.env.CASA_ICONS) : Plugin {
    const folder = proIconsFolder(wanted);

    return {
        name: 'casa-icon-set',
        enforce: 'pre',
        buildStart() {
            this.info(`icons: Font Awesome ${folder ? 'Pro' : 'Free'}`);
        },
        resolveId(source) {
            const style = SET_MODULE.exec(source)?.[1];

            return folder && style ? path.join(folder, `${style}_icons.json`) : undefined;
        },
    };
}

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

// The pages Tilez Cloud shows in a browser (its accounts, its site admins' pages) are not in the public
// code, as its server is not. Only the build that Tilez Cloud serves has them: with CASA_CLOUD_PAGES=on,
// this plugin puts them in the place of the app's src/cloud/cloud_pages.tsx. Every other build, of the
// apps and of Tilez Hub, goes without: they never show those pages.

const PAGES = fileURLToPath(new URL('../../../packages/cloud-pages/src/cloud_pages.tsx', import.meta.url));
const MODULE = './cloud/cloud_pages.tsx';

/** The file with Tilez Cloud's pages for what `wanted` (CASA_CLOUD_PAGES) says, or undefined for a build without them. */
export function cloudPagesFile(wanted: string | undefined, file = PAGES) : string | undefined {
    if (wanted && wanted !== 'on' && wanted !== 'off') {
        throw new Error(`CASA_CLOUD_PAGES is "on", "off" or not set, not "${wanted}".`);
    }

    if (wanted !== 'on') {
        return undefined;
    }

    if (!existsSync(file)) {
        throw new Error(`CASA_CLOUD_PAGES is "on", but Tilez Cloud's pages are not there: ${file}.`);
    }

    return file;
}

/** Builds with Tilez Cloud's pages when asked (see above). */
export function cloudPagesPlugin(wanted = process.env.CASA_CLOUD_PAGES) : Plugin {
    const file = cloudPagesFile(wanted);

    return {
        name: 'casa-cloud-pages',
        enforce: 'pre',
        buildStart() {
            if (file) {
                this.info('with the pages of Tilez Cloud');
            }
        },
        resolveId(source) {
            return file && source === MODULE ? file : undefined;
        },
    };
}

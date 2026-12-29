// The IDs the app has on a device, and its maker: those in apps/app_ids.xcconfig, or the official ones where the private
// repository's file is there (private/app_ids.xcconfig). With CASA_APP_IDS=official, as in the release
// workflows, it stops without them: an official app under another ID would update none that is installed.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_FILE = join('apps', 'app_ids.xcconfig');
const OFFICIAL_FILE = join('private', 'app_ids.xcconfig');

/** The settings of an .xcconfig: `NAME = value`, a line each; comments and includes are left out. */
function settingsOf(file) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);

    return Object.fromEntries(lines.flatMap((line) => {
        const match = /^\s*(\w+)\s*=\s*(.*?)\s*(?:\/\/.*)?$/.exec(line);

        return match ? [[match[1], match[2]]] : [];
    }));
}

/** `{ app, desktop, maker }`: the ID on phones and tablets, the one on computers, and who made it (undefined: not said). */
export function appIds({ root = ROOT, wanted = process.env.CASA_APP_IDS } = {}) {
    const official = join(root, OFFICIAL_FILE);

    if (wanted && wanted !== 'official') {
        throw new Error(`CASA_APP_IDS is "official" or not set, not "${wanted}"`);
    }

    if (wanted === 'official' && !existsSync(official)) {
        throw new Error(`CASA_APP_IDS is "official", but ${OFFICIAL_FILE} is not there`);
    }

    const settings = { ...settingsOf(join(root, PUBLIC_FILE)), ...(existsSync(official) ? settingsOf(official) : {}) };

    return { app: settings.CASA_APP_ID, desktop: settings.CASA_DESKTOP_APP_ID, maker: settings.CASA_MAKER || undefined };
}

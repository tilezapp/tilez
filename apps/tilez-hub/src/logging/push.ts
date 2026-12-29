import { randomBytes, timingSafeEqual } from 'node:crypto';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';

// Pushes to the hub (docs/specs/data-logging.md DL-13, DL-14): a device's request to
// `/push/<name>/<secret>`, for a connection of a receiving driver (Webserver, Ambient Weather) whose
// `path` is that name. The hub checks where it came from and its secret; the driver reads it.

/** Whether a driver receives pushes, and so runs only on the hub (its manifest's `receives`). */
export function isReceiving(driver: string) : boolean {
    return Object.hasOwn(BUILT_IN_MANIFESTS, driver) && BUILT_IN_MANIFESTS[driver as keyof typeof BUILT_IN_MANIFESTS].receives === true;
}

/** A new receiving connection's secret: 128 random bits, as hex digits a device's settings take. */
export function newPushSecret() : string {
    return randomBytes(16).toString('hex');
}

/** Whether `given` is the connection's secret, in constant time. */
export function isPushSecret(given: string, secret: unknown) : boolean {
    if (typeof secret !== 'string' || secret === '') {
        return false;
    }

    const one = Buffer.from(given);
    const other = Buffer.from(secret);

    return one.length === other.length && timingSafeEqual(one, other);
}

/**
 * The name and secret a push's path holds, and the query after them. A device's path ends with "?"
 * or not, and some append their readings with "&" straight after it (Ambient Weather's "Customized"
 * upload): both are taken.
 */
export function splitPushUrl(url: string) : { name: string; secret: string; query: string } | undefined {
    if (!url.startsWith('/push/')) {
        return undefined;
    }

    const rest = url.slice('/push/'.length);
    const end = rest.search(/[?&]/);
    const path = end < 0 ? rest : rest.slice(0, end);
    const query = end < 0 ? '' : rest.slice(end + 1);
    const [name, secret, ...more] = path.split('/').filter((part) => part !== '');

    if (!name || !secret || more.length > 0) {
        return undefined;
    }

    try {
        return { name: decodeURIComponent(name), secret: decodeURIComponent(secret), query };
    } catch {
        // A malformed escape: no connection by that name.
        return undefined;
    }
}

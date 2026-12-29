import type { DisplayInfo } from '@tilez/display-protocol';
import { newCode, normalizeCode } from '@tilez/server-core';

// The displays that ask to join a hub that pairs with codes (docs/specs/displays.md DY-12): each
// shows a code of its own, and the admin page lists it with that code and Allow. A request not
// allowed within ten minutes lapses, and the display asks again. Kept in memory: a request lives
// as long as its display's connection.

export interface JoinRequest {
    /** The code the display shows, as XXXX-XXXX. */
    readonly code: string;
    readonly display: DisplayInfo;
    readonly address: string;
    readonly since: number;
}

export interface JoinRequests {
    /** A new request, which lapses after `REQUEST_LIFETIME_MS` unless taken: `onLapse` then. */
    add(display: DisplayInfo, address: string, now: number, onLapse: () => void) : JoinRequest;
    /** The request with this code, taken out (allowed); the code as shown or typed. */
    take(code: string) : JoinRequest | undefined;
    /** Drops a request: its display went. */
    drop(code: string) : void;
    list() : readonly JoinRequest[];
    /** Drops them all, their timers too. */
    clear() : void;
}

/** How long a request to join waits for Allow. */
export const REQUEST_LIFETIME_MS = 10 * 60_000;
/** At most this many wait at once; the oldest lapses when another comes. */
const MAX_REQUESTS = 10;

const shown = (code: string) : string => `${code.slice(0, 4)}-${code.slice(4)}`;

export function createJoinRequests() : JoinRequests {
    const requests = new Map<string, { request: JoinRequest; timer: NodeJS.Timeout; onLapse: () => void }>();

    function remove(key: string) : { request: JoinRequest; onLapse: () => void } | undefined {
        const entry = requests.get(key);

        if (entry) {
            clearTimeout(entry.timer);
            requests.delete(key);
        }

        return entry;
    }

    return {
        add(display, address, now, onLapse) {
            if (requests.size >= MAX_REQUESTS) {
                const oldest = [...requests.keys()][0];

                if (oldest !== undefined) {
                    remove(oldest)?.onLapse();
                }
            }

            const key = newCode();
            const request = { code: shown(key), display, address, since: now };
            const timer = setTimeout(() => {
                remove(key);
                onLapse();
            }, REQUEST_LIFETIME_MS);

            timer.unref();
            requests.set(key, { request, timer, onLapse });

            return request;
        },

        take(code) {
            return remove(normalizeCode(code))?.request;
        },

        drop(code) {
            remove(normalizeCode(code));
        },

        list() {
            return [...requests.values()].map((entry) => entry.request);
        },

        clear() {
            for (const key of [...requests.keys()]) {
                remove(key);
            }
        },
    };
}

import { timingSafeEqual } from 'node:crypto';
import { normalizeCode } from './pairing_store.ts';

// The hub's PIN, guarded (docs/specs/hub-pairing.md HP-9): wrong PINs per address and in all, per
// hour. One guard for every way a device types the PIN, a browser's or an app's pairing and a
// display's joining (docs/specs/displays.md DY-12), so that they count against the same limit.

/** Wrong PINs per address, and in all, per hour: a PIN has a million values and does not expire, so it gets fewer tries than a code. */
const WRONG_PINS_PER_ADDRESS = 10;
const WRONG_PINS_IN_ALL = 30;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface PinGuard {
    /** Whether the PIN typed is the admin's, as a code is read (`normalizeCode`); in constant time. */
    matches(typed: string, pin: string) : boolean;
    /** Notes a wrong PIN from `address`. */
    noteWrong(address: string, now: number) : void;
    /** Whether `address` may try the PIN now: not after too many wrong ones in the last hour, from it or in all. */
    isBlocked(address: string, now: number) : boolean;
    /** How many wrong PINs came in the last day, for the admin page. */
    wrongInLastDay(now: number) : number;
}

export function createPinGuard() : PinGuard {
    let wrong: { at: number; address: string }[] = [];

    const recent = (now: number) : { at: number; address: string }[] => {
        wrong = wrong.filter((entry) => now - entry.at < DAY_MS);

        return wrong;
    };

    return {
        matches(typed, pin) {
            const given = Buffer.from(normalizeCode(typed));
            const expected = Buffer.from(pin);

            return given.length === expected.length && timingSafeEqual(given, expected);
        },

        noteWrong(address, now) {
            wrong.push({ at: now, address });
        },

        isBlocked(address, now) {
            const lastHour = recent(now).filter((entry) => now - entry.at < HOUR_MS);

            return lastHour.length >= WRONG_PINS_IN_ALL || lastHour.filter((entry) => entry.address === address).length >= WRONG_PINS_PER_ADDRESS;
        },

        wrongInLastDay(now) {
            return recent(now).length;
        },
    };
}

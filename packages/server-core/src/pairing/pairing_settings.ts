import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renameFileSync } from '../service/files.ts';

// How devices pair with tilez-hub, as its admin sets it (docs/specs/hub-pairing.md HP-6 to HP-8):
// <data>/pairing/settings.json, read again when it changed, so that the admin page and the command
// line (`cli pairing`) change it while the server runs. Not the environment any more (CASA_PAIRING).

/**
 * `open`: a device pairs without a code. `pin`: with the admin's PIN of 6 digits. `code`: with a
 * temporary code from the admin page (ten minutes). A temporary code works in every mode (HP-8).
 */
export type PairingMode = 'open' | 'pin' | 'code';

export interface PairingSettings {
    mode: PairingMode;
    /** Six digits; kept as they are, so that the admin page can show them again (HP-7). Set in `pin` mode. */
    pin?: string;
}

export const PAIRING_MODES: readonly PairingMode[] = ['open', 'pin', 'code'];

/** A new hub is open (HP-11, the owner). */
export const DEFAULT_PAIRING: PairingSettings = { mode: 'open' };

export const isPairingMode = (value: unknown) : value is PairingMode => typeof value === 'string' && (PAIRING_MODES as readonly string[]).includes(value);

export const isPin = (value: unknown) : value is string => typeof value === 'string' && /^\d{6}$/.test(value);

export function newPin() : string {
    return String(randomInt(1_000_000)).padStart(6, '0');
}

export class PairingSettingsError extends Error {}

export interface PairingSettingsStore {
    get() : PairingSettings;
    /** Throws a PairingSettingsError for `pin` without a PIN of 6 digits. */
    set(settings: PairingSettings) : void;
}

export function createPairingSettingsStore(dataDir: string) : PairingSettingsStore {
    const dir = path.join(dataDir, 'pairing');
    const file = path.join(dir, 'settings.json');
    let cache: { stamp: string; value: PairingSettings } | undefined;

    /** What the file holds, where it makes sense; open otherwise, as a new hub. */
    function parse(text: string) : PairingSettings {
        const parsed = JSON.parse(text) as Partial<PairingSettings>;

        if (!isPairingMode(parsed.mode) || (parsed.mode === 'pin' && !isPin(parsed.pin))) {
            return DEFAULT_PAIRING;
        }

        return { mode: parsed.mode, ...(isPin(parsed.pin) ? { pin: parsed.pin } : {}) };
    }

    return {
        get() {
            if (!existsSync(file)) {
                return DEFAULT_PAIRING;
            }

            const { mtimeMs, size } = statSync(file);
            const stamp = `${mtimeMs}/${size}`;

            if (cache?.stamp !== stamp) {
                cache = { stamp, value: parse(readFileSync(file, 'utf8')) };
            }

            return cache.value;
        },

        set(settings) {
            if (!isPairingMode(settings.mode)) {
                throw new PairingSettingsError('The pairing mode is "open", "pin" or "code".');
            }

            if (settings.pin !== undefined && !isPin(settings.pin)) {
                throw new PairingSettingsError('A PIN has 6 digits.');
            }

            if (settings.mode === 'pin' && settings.pin === undefined) {
                throw new PairingSettingsError('PIN pairing needs a PIN of 6 digits.');
            }

            mkdirSync(dir, { recursive: true, mode: 0o700 });

            const temporary = `${file}~${process.pid}`;
            const value: PairingSettings = { mode: settings.mode, ...(settings.pin === undefined ? {} : { pin: settings.pin }) };

            writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
            renameFileSync(temporary, file);
            cache = undefined;
        },
    };
}

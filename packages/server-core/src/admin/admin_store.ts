import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renameFileSync } from '../service/files.ts';

// tilez-hub's one admin password (docs/specs/hub-pairing.md HP-1 to HP-5), kept as a scrypt hash
// (Node's own: no native module in the bundle), and the browsers signed in with it. One file,
// <data>/admin/admin.json, shared by the running server and the command line (`cli admin-password`):
// each reads it again when it changed. A browser's admin session is kept here, by the paired
// browser's id, not in its cookie: the cookie stays its pairing.

/** About 100 ms and 32 MiB on a Raspberry Pi 4: slow to guess, fast enough to sign in. */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1 };
const KEY_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

/** An admin session lasts this long from its last use (HP-3, as casa-server QCS-10). */
export const ADMIN_SESSION_MS = 30 * 24 * 60 * 60_000;
/** A session's last use is written at most this often. */
const SEEN_RESOLUTION_MS = 5 * 60_000;

export class AdminPasswordError extends Error {}

function deriveKey(password: string, salt: Buffer, options: { N: number; r: number; p: number }) : Promise<Buffer> {
    const scryptOptions: ScryptOptions = { ...options, maxmem: 256 * options.N * options.r };

    return new Promise((resolve, reject) => {
        scrypt(password.normalize('NFC'), salt, KEY_LENGTH, scryptOptions, (error, key) => (error ? reject(error) : resolve(key)));
    });
}

/** `scrypt$<N>$<r>$<p>$<salt>$<hash>`, base64url: the parameters travel with the hash, so they can grow. */
export async function hashPassword(password: string) : Promise<string> {
    const salt = randomBytes(16);
    const key = await deriveKey(password, salt, SCRYPT);

    return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string) : Promise<boolean> {
    const [kind, n, r, p, salt, hash] = stored.split('$');

    if (kind !== 'scrypt' || !salt || !hash) {
        return false;
    }

    const expected = Buffer.from(hash, 'base64url');
    const key = await deriveKey(password, Buffer.from(salt, 'base64url'), { N: Number(n), r: Number(r), p: Number(p) });

    return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Why a password cannot be the admin password; undefined when it can. */
export function adminPasswordProblem(password: string) : string | undefined {
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `The admin password has at least ${MIN_PASSWORD_LENGTH} characters.`;
    }

    return password.length > MAX_PASSWORD_LENGTH ? `The admin password has at most ${MAX_PASSWORD_LENGTH} characters.` : undefined;
}

interface AdminSession {
    /** The paired browser's id. */
    client: string;
    /** ISO date of its last use. */
    seen: string;
}

interface AdminFile {
    passwordHash?: string;
    sessions: AdminSession[];
}

export interface AdminStore {
    hasPassword() : boolean;
    /** Throws an AdminPasswordError for a password that is too short or too long. */
    setPassword(password: string) : Promise<void>;
    /** Removes the password and every session (HP-5). */
    removePassword() : void;
    /** Whether this is the password; false when none is set. As slow either way. */
    verify(password: string) : Promise<boolean>;
    /** Signs a paired browser in (HP-3). */
    startSession(client: string, now?: Date) : void;
    /** Whether a paired browser is signed in, its session used in the last 30 days; notes that it was used. */
    hasSession(client: string, now?: Date) : boolean;
    endSession(client: string) : void;
    /** Signs every browser out but `except`: the password changed. */
    endSessions(except?: string) : void;
}

/** Checked against when no password is set, so that a wrong password takes as long either way. */
let decoyHash: Promise<string> | undefined;

/** Keeps the admin password of the service whose data folder is `dataDir`. */
export function createAdminStore(dataDir: string) : AdminStore {
    const dir = path.join(dataDir, 'admin');
    const file = path.join(dir, 'admin.json');
    let cache: { stamp: string; value: AdminFile } | undefined;

    function read() : AdminFile {
        if (!existsSync(file)) {
            return { sessions: [] };
        }

        const { mtimeMs, size } = statSync(file);
        const stamp = `${mtimeMs}/${size}`;

        if (cache?.stamp !== stamp) {
            const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<AdminFile>;

            cache = { stamp, value: { ...(typeof parsed.passwordHash === 'string' ? { passwordHash: parsed.passwordHash } : {}), sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [] } };
        }

        return cache.value;
    }

    function write(value: AdminFile) : void {
        mkdirSync(dir, { recursive: true, mode: 0o700 });

        const temporary = `${file}~${process.pid}`;

        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
        renameFileSync(temporary, file);
        cache = undefined;
    }

    const isLive = (session: AdminSession, now: Date) : boolean => now.getTime() - new Date(session.seen).getTime() <= ADMIN_SESSION_MS;

    return {
        hasPassword() {
            return read().passwordHash !== undefined;
        },

        async setPassword(password) {
            const problem = adminPasswordProblem(password);

            if (problem) {
                throw new AdminPasswordError(problem);
            }

            const passwordHash = await hashPassword(password);

            write({ ...read(), passwordHash });
        },

        removePassword() {
            write({ sessions: [] });
        },

        async verify(password) {
            const { passwordHash } = read();

            if (passwordHash === undefined || password.length > MAX_PASSWORD_LENGTH) {
                decoyHash ??= hashPassword(randomBytes(16).toString('hex'));
                await verifyPassword(password.slice(0, MAX_PASSWORD_LENGTH), await decoyHash);

                return false;
            }

            return verifyPassword(password, passwordHash);
        },

        startSession(client, now = new Date()) {
            const current = read();
            const sessions = current.sessions.filter((session) => session.client !== client && isLive(session, now));

            write({ ...current, sessions: [...sessions, { client, seen: now.toISOString() }] });
        },

        hasSession(client, now = new Date()) {
            const current = read();
            const session = current.sessions.find((entry) => entry.client === client);

            if (!session || !isLive(session, now)) {
                return false;
            }

            if (now.getTime() - new Date(session.seen).getTime() > SEEN_RESOLUTION_MS) {
                write({ ...current, sessions: current.sessions.map((entry) => (entry === session ? { ...entry, seen: now.toISOString() } : entry)) });
            }

            return true;
        },

        endSession(client) {
            const current = read();

            if (current.sessions.some((session) => session.client === client)) {
                write({ ...current, sessions: current.sessions.filter((session) => session.client !== client) });
            }
        },

        endSessions(except) {
            const current = read();

            write({ ...current, sessions: current.sessions.filter((session) => session.client === except) });
        },
    };
}

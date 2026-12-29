import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { schemaVersionOf } from '@tilez/model';
import { renameFileSync } from '../service/files.ts';

// The dashboards the Tilez Service keeps (requirements S-1, S-1a and S-5 in
// docs/specs/dashboard-editor.md): one file per dashboard, by name, in the data folder. A
// dashboard's version is a hash of its text, so a device that saves says which version it had, and
// a save over a newer one is refused instead of losing another device's edit. The calls are
// synchronous, so a check and the write after it cannot interleave with another request's.
//
// A dashboard has an id (docs/specs/hub-usability.md HB-5), in a file beside its own
// (`<name>.id`): given when it is made, or the first time it is read by a hub that has ids; kept
// through renames, and its own for a copy. Devices follow a dashboard by its id, through renames
// and deletes (HB-6, HB-7).

export interface DashboardEntry {
    /** Kept through renames (hub-usability.md HB-5); absent from a store without ids (Tilez Cloud's, for now). */
    id?: string;
    name: string;
    version: string;
    /** When it was last saved (ISO 8601). */
    updated: string;
    size: number;
    /** The schema version the file says it is in; null when it says none (server-admin A-12). */
    schemaVersion: number | null;
}

/** A save's condition: over this version, only as a new dashboard, or over whatever is there. */
export type SaveCondition = { version: string } | 'new' | 'any';

export type SaveResult = { ok: true; version: string; created: boolean; id?: string } | { ok: false; current: string | undefined };

/**
 * Why a delete, a rename or a duplicate was refused: no such dashboard, a newer version, or the new
 * name taken. Done: the id of the dashboard deleted or renamed, or of the copy.
 */
export type ChangeResult = { ok: true; id?: string } | { ok: false; why: 'missing' | 'changed' | 'taken'; current?: string | undefined };

export interface DashboardStore {
    list() : Promise<DashboardEntry[]>;
    read(name: string) : Promise<{ text: string; version: string; id?: string } | undefined>;
    save(name: string, text: string, condition: SaveCondition) : Promise<SaveResult>;
    /** Deletes the dashboard if it is still at `version`. */
    remove(name: string, version: string) : Promise<ChangeResult>;
    /** Gives the dashboard another name, if it is still at `version` and the name is free. */
    rename(name: string, to: string, version: string) : Promise<ChangeResult>;
    /** A copy under a new name (casa-server CS-7); its version is its own from then on. */
    duplicate(name: string, to: string, version: string) : Promise<ChangeResult>;
}

/** A save a store turns down, with why, for the device (tilez-cloud: credentials in clear, secrets SE-19). */
export class DashboardRefusedError extends Error {}

/** Names as people give them ("Kitchen tablet", "phone-2"): no slashes, nothing hidden, at most 64. */
const NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9_-])?$/;

export function isDashboardName(name: string) : boolean {
    return NAME_PATTERN.test(name);
}

function isSameFile(first: string, second: string) : boolean {
    const [one, other] = [statSync(first), statSync(second)];

    return one.dev === other.dev && one.ino === other.ino;
}

export function versionOf(text: string) : string {
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

const ID_PATTERN = /^[0-9a-f]{16}$/;

/** A new dashboard id (hub-usability.md HB-5), as every store gives them. */
export const newDashboardId = () : string => randomBytes(8).toString('hex');

export const isDashboardId = (value: unknown) : value is string => typeof value === 'string' && ID_PATTERN.test(value);

const newId = newDashboardId;

export function createDashboardStore(dataDir: string) : DashboardStore {
    const dir = path.join(dataDir, 'dashboards');
    const fileOf = (name: string) : string => path.join(dir, `${name}.json`);
    const idFileOf = (name: string) : string => path.join(dir, `${name}.id`);
    const currentVersion = (name: string) : string | undefined =>
        isDashboardName(name) && existsSync(fileOf(name)) ? versionOf(readFileSync(fileOf(name), 'utf8')) : undefined;

    function writeId(name: string, id: string) : string {
        // Written aside and renamed, as a dashboard is.
        const temporary = `${idFileOf(name)}.${process.pid}.tmp`;
        writeFileSync(temporary, `${id}\n`);
        renameFileSync(temporary, idFileOf(name));

        return id;
    }

    /** The dashboard's id; one is made the first time it is asked for. */
    function idOf(name: string) : string {
        const kept = existsSync(idFileOf(name)) ? readFileSync(idFileOf(name), 'utf8').trim() : '';

        return isDashboardId(kept) ? kept : writeId(name, newId());
    }

    /** The checks a delete and a rename share: the dashboard is there, at the version the client had. */
    function check(name: string, version: string) : ChangeResult {
        const current = currentVersion(name);
        if (current === undefined) {
            return { ok: false, why: 'missing' };
        }

        return current === version ? { ok: true } : { ok: false, why: 'changed', current };
    }

    return {
        async list() {
            if (!existsSync(dir)) {
                return [];
            }

            return readdirSync(dir)
                .filter((file) => file.endsWith('.json') && isDashboardName(file.slice(0, -5)))
                .map((file) => {
                    const full = path.join(dir, file);
                    const text = readFileSync(full, 'utf8');

                    const name = file.slice(0, -5);

                    return { id: idOf(name), name, version: versionOf(text), updated: statSync(full).mtime.toISOString(), size: Buffer.byteLength(text), schemaVersion: schemaVersionOf(text) ?? null };
                })
                .sort((a, b) => a.name.localeCompare(b.name));
        },
        async read(name) {
            if (!isDashboardName(name) || !existsSync(fileOf(name))) {
                return undefined;
            }

            const text = readFileSync(fileOf(name), 'utf8');

            return { text, version: versionOf(text), id: idOf(name) };
        },
        async save(name, text, condition) {
            if (!isDashboardName(name)) {
                throw new Error(`not a dashboard name: ${JSON.stringify(name)}`);
            }

            const exists = existsSync(fileOf(name));
            const current = exists ? versionOf(readFileSync(fileOf(name), 'utf8')) : undefined;
            const allowed = condition === 'any' || (condition === 'new' ? !exists : current === condition.version);
            if (!allowed) {
                return { ok: false, current };
            }

            mkdirSync(dir, { recursive: true });
            // Written aside and renamed, so a reader never sees half a file.
            const temporary = `${fileOf(name)}.${process.pid}.tmp`;
            writeFileSync(temporary, text);
            renameFileSync(temporary, fileOf(name));

            // A new dashboard gets an id of its own, whatever was left beside a file of that name.
            return { ok: true, version: versionOf(text), created: !exists, id: exists ? idOf(name) : writeId(name, newId()) };
        },
        async remove(name, version) {
            const checked = check(name, version);
            if (!checked.ok) {
                return checked;
            }

            const id = idOf(name);

            rmSync(fileOf(name));
            rmSync(idFileOf(name), { force: true });

            return { ok: true, id };
        },
        async rename(name, to, version) {
            if (!isDashboardName(to)) {
                throw new Error(`not a dashboard name: ${JSON.stringify(to)}`);
            }

            const checked = check(name, version);
            if (!checked.ok) {
                return checked;
            }
            // A name that differs only in case is the same file on Windows and macOS: that is not taken.
            if (existsSync(fileOf(to)) && !isSameFile(fileOf(name), fileOf(to))) {
                return { ok: false, why: 'taken' };
            }

            const id = idOf(name);

            renameFileSync(fileOf(name), fileOf(to));
            renameFileSync(idFileOf(name), idFileOf(to));

            return { ok: true, id };
        },
        async duplicate(name, to, version) {
            if (!isDashboardName(to)) {
                throw new Error(`not a dashboard name: ${JSON.stringify(to)}`);
            }

            const checked = check(name, version);
            if (!checked.ok) {
                return checked;
            }
            // A name that differs only in case is taken too, on every system: on Windows and macOS it
            // is the same file, and a device there could not keep both.
            const file = `${to}.json`.toLowerCase();
            if (readdirSync(dir).some((existing) => existing.toLowerCase() === file)) {
                return { ok: false, why: 'taken' };
            }

            const temporary = `${fileOf(to)}.${process.pid}.tmp`;
            copyFileSync(fileOf(name), temporary);
            renameFileSync(temporary, fileOf(to));

            return { ok: true, id: writeId(to, newId()) };
        },
    };
}

import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRole, type Role } from '../service/permissions.ts';
import { renameFileSync } from '../service/files.ts';

// Which browsers are paired with the service, and the one-time codes that pair them (the owner's
// choice, 2026-10-15). Both are files in <data>/pairing, shared by the running server and the
// command line (`cli pair`, `cli revoke`), so either can change them; each reads them again when
// they changed. Tokens and codes are kept only as SHA-256 hashes.
//
// A paired browser has a folder of its own, <data>/clients/<id>, which modules keep its data in
// (the bridge module its storage: the dashboard is per browser). Revoking a browser removes it.

export type ClientKind = 'browser' | 'app' | 'display';

/** A paired browser, as the service and its pages show it. */
export interface PairedClient {
    id: string;
    name: string;
    /**
     * A browser (cookie), a native app (bearer token), or a display (its token, on its own WebSocket
     * only: docs/specs/displays.md DY-27). Pairings made before 2026-10-16 are browsers.
     */
    kind: ClientKind;
    /**
     * What it may do (permissions.ts); a pairing is an admin, as every one made before roles
     * (2026-10-24). Not looked at on tilez-hub, which has no roles (hub-pairing HP-1).
     */
    role: Role;
    /** The space it belongs to on tilez-cloud (cloud-spaces SP-1); absent: the one space, `home`. */
    space?: string;
    /** ISO dates. */
    paired: string;
    lastSeen: string;
}

/**
 * Whether a browser or app that joined is online now, and which of the hub's dashboards it shows
 * (docs/specs/hub-usability.md HB-18): a browser with several tabs may show several.
 */
export interface ClientPresence {
    online: boolean;
    showing: string[];
}

/** A paired device as a store keeps it (both kinds: this file's, and tilez-cloud's on Azure). */
export interface StoredClient extends Omit<PairedClient, 'kind' | 'role'> {
    kind?: ClientKind;
    role?: Role;
    /** The user a device signed in as, from tilez-hub's local users until 2026-11-13 (hub-pairing HP-10): kept, not used. */
    userId?: string;
    tokenHash: string;
}

export interface StoredCode {
    hash: string;
    expires: string;
    /** The space a device paired with it joins; absent: `home`. */
    space?: string;
}

/** How long a pairing code works. */
export const CODE_LIFETIME_MS = 10 * 60_000;
/** At most this many unused codes; the oldest goes when another is made. */
export const MAX_CODES = 20;
/** lastSeen is written at most this often per browser. */
export const LAST_SEEN_RESOLUTION_MS = 5 * 60_000;
const MAX_NAME_LENGTH = 60;

/** Crockford's base 32: no I, L, O or U, so a code read aloud or from a screen is not mistyped. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;

/** How tokens and codes are kept. */
export const pairingHash = (value: string) : string => createHash('sha256').update(value).digest('hex');
const hash = pairingHash;

/** A code as typed: case, spaces and dashes do not matter, and O, I and L are read as 0 and 1. */
export function normalizeCode(typed: string) : string {
    return typed.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

export function newCode() : string {
    let code = '';
    for (let index = 0; index < CODE_LENGTH; index++) {
        code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    }

    return code;
}

/** A device as the service shows it: without its token's hash; the kind and role of pairings made before those were kept. */
export const visibleClient = ({ id, name, kind, role, space, paired, lastSeen }: StoredClient) : PairedClient => ({
    id,
    name,
    kind: kind ?? 'browser',
    role: isRole(role) ? role : 'admin',
    ...(space === undefined ? {} : { space }),
    paired,
    lastSeen,
});

const DEFAULT_NAMES: Readonly<Record<ClientKind, string>> = { browser: 'Browser', app: 'Tilez app', display: 'Display' };

/** A new paired device and its token, shown once: the device keeps only its hash. */
export function newClient(name: string, now: Date, kind: ClientKind = 'browser', space?: string) : { stored: StoredClient; token: string } {
    const token = randomBytes(32).toString('base64url');
    const stored: StoredClient = {
        id: randomBytes(8).toString('hex'),
        name: name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME_LENGTH) || DEFAULT_NAMES[kind],
        kind,
        role: 'admin',
        ...(space === undefined ? {} : { space }),
        paired: now.toISOString(),
        lastSeen: now.toISOString(),
        tokenHash: hash(token),
    };

    return { stored, token };
}

export interface PairingStore {
    /** A new one-time code, shown as XXXX-XXXX; a device paired with it joins `space` (tilez-cloud), else `home`. */
    createCode(now?: Date, space?: string) : Promise<{ code: string; expires: Date }>;
    /** Uses up the code and pairs a browser; null when the code is unknown or expired. */
    pair(code: string, name: string, now?: Date, kind?: ClientKind) : Promise<{ client: PairedClient; token: string } | null>;
    /** Pairs a browser or an app without a code (open pairing, CASA_PAIRING=open). */
    pairWithoutCode(name: string, now?: Date, kind?: ClientKind, space?: string) : Promise<{ client: PairedClient; token: string }>;
    /** Unpairs every device of a space and removes their data (cloud-spaces SP-7, SP-8); the ids unpaired. */
    revokeSpace(space: string) : Promise<string[]>;
    /**
     * Unpairs the devices stored as browsers (tilez-cloud has none: cloud-accounts AC-25); the ids
     * unpaired. Not those stored without a kind (before 2026-10-16): an app's may be among them.
     */
    removeBrowsers() : Promise<string[]>;
    /** The browser a session token belongs to; null when it is not paired (any more). */
    authenticate(token: string, now?: Date) : Promise<PairedClient | null>;
    isPaired(id: string) : Promise<boolean>;
    /** For a browser with a page open: whether it is still paired; notes that it was seen. */
    stillPaired(id: string, now?: Date) : Promise<boolean>;
    clients() : Promise<PairedClient[]>;
    /** Unpairs the browser and removes its data; false when there was no such browser. */
    revoke(id: string) : Promise<boolean>;
    /** Makes a paired browser or app an admin or a reader; false when there is no such one. */
    setRole(id: string, role: Role) : Promise<boolean>;
    /** Gives a paired browser or app another name; false when there is no such one. */
    setName(id: string, name: string) : Promise<boolean>;
    /** The browser's own folder, for modules to keep its data in. */
    clientDir(id: string) : string;
}

/** Keeps the pairings of the service whose data folder is `dataDir`. */
export function createPairingStore(dataDir: string) : PairingStore {
    const dir = path.join(dataDir, 'pairing');
    const clientsFile = path.join(dir, 'clients.json');
    const codesFile = path.join(dir, 'codes.json');
    const cache = new Map<string, { stamp: string; value: unknown }>();

    function read<T>(file: string) : T[] {
        if (!existsSync(file)) {
            return [];
        }

        const { mtimeMs, size } = statSync(file);
        const stamp = `${mtimeMs}/${size}`;
        const cached = cache.get(file);
        if (cached?.stamp === stamp) {
            return cached.value as T[];
        }

        const value = JSON.parse(readFileSync(file, 'utf8')) as T[];
        cache.set(file, { stamp, value });

        return value;
    }

    function write(file: string, value: unknown[]) : void {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const temporary = `${file}~${process.pid}`;
        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
        renameFileSync(temporary, file);
        cache.delete(file);
    }

    const visible = visibleClient;
    const clientDir = (id: string) : string => path.join(dataDir, 'clients', id);

    function seen(clients: StoredClient[], client: StoredClient, now: Date) : void {
        if (now.getTime() - new Date(client.lastSeen).getTime() > LAST_SEEN_RESOLUTION_MS) {
            write(clientsFile, clients.map((entry) => (entry === client ? { ...entry, lastSeen: now.toISOString() } : entry)));
        }
    }

    function addClient(name: string, now: Date, kind: ClientKind = 'browser', space?: string) : { client: PairedClient; token: string } {
        const { stored, token } = newClient(name, now, kind, space);
        write(clientsFile, [...read<StoredClient>(clientsFile), stored]);

        return { client: visible(stored), token };
    }

    return {
        async createCode(now = new Date(), space) {
            const code = newCode();
            const expires = new Date(now.getTime() + CODE_LIFETIME_MS);
            const live = read<StoredCode>(codesFile).filter((entry) => new Date(entry.expires) > now);
            write(codesFile, [...live, { hash: hash(code), expires: expires.toISOString(), ...(space === undefined ? {} : { space }) }].slice(-MAX_CODES));

            return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires };
        },
        async pair(typed, name, now = new Date(), kind = 'browser') {
            const codeHash = hash(normalizeCode(typed));
            const codes = read<StoredCode>(codesFile);
            const match = codes.find((entry) => entry.hash === codeHash && new Date(entry.expires) > now);
            if (!match) {
                return null;
            }

            write(codesFile, codes.filter((entry) => entry !== match && new Date(entry.expires) > now));

            return addClient(name, now, kind, match.space);
        },
        async pairWithoutCode(name, now = new Date(), kind = 'browser', space) {
            return addClient(name, now, kind, space);
        },
        async revokeSpace(space) {
            const ids = read<StoredClient>(clientsFile).filter((entry) => entry.space === space).map((entry) => entry.id);

            for (const id of ids) {
                await this.revoke(id);
            }

            return ids;
        },
        async authenticate(token, now = new Date()) {
            const tokenHash = hash(token);
            const clients = read<StoredClient>(clientsFile);
            const client = clients.find((entry) => entry.tokenHash === tokenHash);
            if (!client) {
                return null;
            }

            seen(clients, client, now);

            return visible(client);
        },
        async isPaired(id) {
            return read<StoredClient>(clientsFile).some((entry) => entry.id === id);
        },
        async stillPaired(id, now = new Date()) {
            const clients = read<StoredClient>(clientsFile);
            const client = clients.find((entry) => entry.id === id);
            if (client) {
                seen(clients, client, now);
            }

            return client !== undefined;
        },
        async clients() {
            return read<StoredClient>(clientsFile).map(visible);
        },
        async revoke(id) {
            const clients = read<StoredClient>(clientsFile);
            if (!clients.some((entry) => entry.id === id)) {
                return false;
            }

            write(clientsFile, clients.filter((entry) => entry.id !== id));
            rmSync(clientDir(id), { recursive: true, force: true });

            return true;
        },
        async removeBrowsers() {
            const clients = read<StoredClient>(clientsFile);
            const gone = clients.filter((entry) => entry.kind === 'browser').map((entry) => entry.id);

            if (gone.length > 0) {
                write(clientsFile, clients.filter((entry) => !gone.includes(entry.id)));

                for (const id of gone) {
                    rmSync(clientDir(id), { recursive: true, force: true });
                }
            }

            return gone;
        },
        async setRole(id, role) {
            const clients = read<StoredClient>(clientsFile);
            if (!clients.some((entry) => entry.id === id)) {
                return false;
            }

            write(clientsFile, clients.map((entry) => (entry.id === id ? { ...entry, role } : entry)));

            return true;
        },
        async setName(id, name) {
            const clients = read<StoredClient>(clientsFile);
            if (!clients.some((entry) => entry.id === id)) {
                return false;
            }

            write(clientsFile, clients.map((entry) => (entry.id === id ? { ...entry, name } : entry)));

            return true;
        },
        clientDir,
    };
}

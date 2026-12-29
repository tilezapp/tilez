import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renameFileSync } from '../service/files.ts';

// tilez-hub's credentials kept apart from its dashboard files, on request (CASA_SECRETS=store,
// docs/specs/secrets.md SE-6): one file per dashboard, its credentials' values encrypted with
// AES-256-GCM under the server's key. The key is in a file of its own, kept apart from the data
// folder, so that a copy of the data folder alone gives no credentials.

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const FORMAT = 1;

export class SecretKeyError extends Error {}

/**
 * The server's key, from `file`; made there when there is none (`made` says so). A file that holds
 * anything but a key is refused, so that a wrong path does not quietly start a new key.
 */
export function loadSecretKey(file: string) : { key: Buffer; made: boolean } {
    if (existsSync(file)) {
        const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');

        if (key.length !== KEY_BYTES) {
            throw new SecretKeyError(`${file} does not hold a key of the server's (32 bytes, base64)`);
        }

        return { key, made: false };
    }

    const key = randomBytes(KEY_BYTES);

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${key.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });

    return { key, made: true };
}

/** A dashboard's credentials, by placeholder name (docs/specs/secrets.md SE-3). */
export type SecretValues = Record<string, string>;

export interface SecretStore {
    /** The dashboard's credentials; none when it has none kept here. Throws when its file was changed or the key is not the one it was made with. */
    read(dashboard: string) : Promise<SecretValues>;
    /** Keeps the dashboard's credentials; none removes its file. */
    write(dashboard: string, values: SecretValues) : Promise<void>;
    remove(dashboard: string) : Promise<void>;
}

/** What a file holds: the values as JSON, encrypted; the dashboard's name is bound to them. */
interface SealedFile {
    format: number;
    nonce: string;
    data: string;
    tag: string;
}

function boundTo(dashboard: string) : Buffer {
    return Buffer.from(`casa-secrets/${FORMAT}/${dashboard}`, 'utf8');
}

/** A dashboard's credentials sealed under `key`, bound to its name: the text to keep (a file here; a blob on tilez-cloud's Azure kind). */
export function sealSecretValues(key: Buffer, dashboard: string, values: SecretValues) : string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);

    cipher.setAAD(boundTo(dashboard));

    const data = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
    const sealed: SealedFile = { format: FORMAT, nonce: nonce.toString('base64'), data: data.toString('base64'), tag: cipher.getAuthTag().toString('base64') };

    return `${JSON.stringify(sealed)}\n`;
}

/** What `sealSecretValues` sealed. Throws when the text was changed, is another dashboard's, or the key is not the one it was sealed with. */
export function openSecretValues(key: Buffer, dashboard: string, text: string) : SecretValues {
    const sealed = JSON.parse(text) as SealedFile;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.nonce, 'base64'));

    decipher.setAAD(boundTo(dashboard));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));

    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')) as SecretValues;
}

export function createSecretStore(dataDir: string, key: Buffer) : SecretStore {
    const dir = path.join(dataDir, 'secrets');
    const fileOf = (dashboard: string) : string => path.join(dir, `${dashboard}.json`);

    return {
        async read(dashboard) {
            if (!existsSync(fileOf(dashboard))) {
                return {};
            }

            return openSecretValues(key, dashboard, readFileSync(fileOf(dashboard), 'utf8'));
        },

        async write(dashboard, values) {
            if (Object.keys(values).length === 0) {
                rmSync(fileOf(dashboard), { force: true });
                return;
            }

            const temporary = `${fileOf(dashboard)}.tmp`;

            mkdirSync(dir, { recursive: true });
            writeFileSync(temporary, sealSecretValues(key, dashboard, values), { mode: 0o600 });
            renameFileSync(temporary, fileOf(dashboard));
        },

        async remove(dashboard) {
            rmSync(fileOf(dashboard), { force: true });
        },
    };
}

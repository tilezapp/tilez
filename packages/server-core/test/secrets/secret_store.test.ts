import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDashboardStore, type DashboardStore } from '../../src/dashboards/dashboard_store.ts';
import { withSecretStore } from '../../src/secrets/secret_dashboard_store.ts';
import { createSecretStore, loadSecretKey, SecretKeyError, type SecretStore } from '../../src/secrets/secret_store.ts';

/** A dashboard file as the app writes it, with made-up hosts and credentials. */
function dashboardText(config: { password: string; token: string }) : string {
    const file = {
        schemaVersion: 4,
        grid: { columns: 4 },
        connections: {
            anna: { driver: 'anna', config: { host: '10.0.0.3', username: 'smile', password: config.password } },
            hub: { driver: 'installed-hub', config: { host: '10.0.0.4', token: config.token } },
        },
        screens: [{ name: 'Main', tiles: [] }],
    };

    return `${JSON.stringify(file, null, 2)}\n`;
}

const secretKeysOf = (driver: string) : string[] => (driver === 'anna' ? ['password'] : []);

describe('the secret store (secrets SE-6)', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-secrets-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('makes the key once, keeps it, and refuses a file that is not a key', async () => {
        const file = path.join(dir, 'keys', 'casa.key');
        const first = loadSecretKey(file);
        const second = loadSecretKey(file);

        expect(first.made).toBe(true);
        expect(second.made).toBe(false);
        expect(second.key.equals(first.key)).toBe(true);

        await writeFile(file, 'not a key\n');
        expect(() => loadSecretKey(file)).toThrow(SecretKeyError);
    });

    it('keeps values encrypted, bound to their dashboard, and only with the key they were made with', async () => {
        const { key } = loadSecretKey(path.join(dir, 'casa.key'));
        const store = createSecretStore(path.join(dir, 'data'), key);

        await store.write('Kitchen', { 'anna.password': 'made-up-pw' });

        expect(await store.read('Kitchen')).toEqual({ 'anna.password': 'made-up-pw' });
        expect(await readFile(path.join(dir, 'data', 'secrets', 'Kitchen.json'), 'utf8')).not.toContain('made-up-pw');

        // A file copied to another dashboard's name does not open.
        await writeFile(path.join(dir, 'data', 'secrets', 'Hall.json'), await readFile(path.join(dir, 'data', 'secrets', 'Kitchen.json')));
        await expect(store.read('Hall')).rejects.toThrow();

        // Another key does not open it.
        const other = createSecretStore(path.join(dir, 'data'), loadSecretKey(path.join(dir, 'other.key')).key);
        await expect(other.read('Kitchen')).rejects.toThrow();

        await store.write('Kitchen', {});
        expect(await store.read('Kitchen')).toEqual({});
    });
});

describe('dashboards with their credentials kept apart (secrets SE-6 to SE-9)', () => {
    let dir: string;
    let files: DashboardStore;
    let secrets: SecretStore;
    let dashboards: DashboardStore;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-secrets-'));
        files = createDashboardStore(path.join(dir, 'data'));
        secrets = createSecretStore(path.join(dir, 'data'), loadSecretKey(path.join(dir, 'casa.key')).key);
        dashboards = withSecretStore(files, secrets, secretKeysOf);
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    const fileOf = (name: string) : Promise<string> => readFile(path.join(dir, 'data', 'dashboards', `${name}.json`), 'utf8');

    it('keeps a built-in driver\'s credential apart, and gives the dashboard back with it (SE-9)', async () => {
        const text = dashboardText({ password: 'made-up-pw', token: 'made-up-token' });
        const saved = await dashboards.save('Kitchen', text, 'new');

        expect(saved.ok).toBe(true);

        const file = await fileOf('Kitchen');

        expect(file).not.toContain('made-up-pw');
        expect(file).toContain('"password": "${secret:anna.password}"');
        // An installed driver's fields are not known here: they stay in the file.
        expect(file).toContain('made-up-token');

        const read = await dashboards.read('Kitchen');

        expect(read?.text).toBe(text);
        expect(saved.ok && read?.version).toBe(saved.ok && saved.version);
    });

    it('saves over the version it gave, and keeps the value of a placeholder that comes back unchanged', async () => {
        const first = await dashboards.save('Kitchen', dashboardText({ password: 'made-up-pw', token: 't' }), 'new');
        if (!first.ok) {
            throw new Error('not saved');
        }

        // A device that saves the file as stored, placeholder and all.
        const stored = await files.read('Kitchen');
        const again = await dashboards.save('Kitchen', stored!.text, { version: first.version });

        expect(again.ok).toBe(true);
        expect(await secrets.read('Kitchen')).toEqual({ 'anna.password': 'made-up-pw' });
        expect((await dashboards.read('Kitchen'))?.text).toContain('"password": "made-up-pw"');
    });

    it('moves a value typed into a file by hand at its next save (SE-8)', async () => {
        await mkdir(path.join(dir, 'data', 'dashboards'), { recursive: true });
        await writeFile(path.join(dir, 'data', 'dashboards', 'Hall.json'), dashboardText({ password: 'typed-by-hand', token: 't' }));

        const read = await dashboards.read('Hall');

        expect(read?.text).toContain('typed-by-hand');
        expect((await dashboards.save('Hall', read!.text, { version: read!.version })).ok).toBe(true);
        expect(await fileOf('Hall')).not.toContain('typed-by-hand');
        expect(await secrets.read('Hall')).toEqual({ 'anna.password': 'typed-by-hand' });
    });

    it('carries the credentials along when a dashboard is renamed, duplicated or deleted', async () => {
        const saved = await dashboards.save('Kitchen', dashboardText({ password: 'made-up-pw', token: 't' }), 'new');
        if (!saved.ok) {
            throw new Error('not saved');
        }

        expect(await dashboards.duplicate('Kitchen', 'Kitchen copy', saved.version)).toMatchObject({ ok: true });
        expect(await dashboards.rename('Kitchen', 'Hall', saved.version)).toMatchObject({ ok: true });
        expect((await dashboards.read('Hall'))?.text).toContain('made-up-pw');
        expect((await dashboards.read('Kitchen copy'))?.text).toContain('made-up-pw');
        expect(await secrets.read('Kitchen')).toEqual({});

        expect(await dashboards.remove('Hall', saved.version)).toMatchObject({ ok: true });
        expect(await readdir(path.join(dir, 'data', 'secrets'))).toEqual(['Kitchen copy.json']);
    });
});

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CODE_LIFETIME_MS, createPairingStore, normalizeCode } from '../../src/pairing/pairing_store.ts';

describe('pairing store', () => {
    let dataDir: string;

    beforeEach(async () => {
        dataDir = await mkdtemp(path.join(os.tmpdir(), 'casa-pairing-'));
    });

    afterEach(async () => {
        await rm(dataDir, { recursive: true, force: true });
    });

    it('pairs a browser with a code that works once', async () => {
        const store = createPairingStore(dataDir);
        const { code } = await store.createCode();
        expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);

        const paired = await store.pair(code.toLowerCase().replace('-', ' '), 'Kitchen iPad');
        expect(paired?.client.name).toBe('Kitchen iPad');
        expect(await store.authenticate(paired!.token)).toMatchObject({ id: paired!.client.id, name: 'Kitchen iPad' });
        expect(await store.pair(code, 'Again')).toBeNull();
        expect(await store.authenticate('not-a-token-of-this-server')).toBeNull();
    });

    it('refuses an expired code', async () => {
        const store = createPairingStore(dataDir);
        const now = new Date();
        const { code } = await store.createCode(now);

        expect(await store.pair(code, 'Late', new Date(now.getTime() + CODE_LIFETIME_MS + 1))).toBeNull();
    });

    it('reads codes as people type them', async () => {
        expect(normalizeCode(' ab0o-1il ')).toBe('AB00111');
    });

    it('keeps no token or code in the clear', async () => {
        const store = createPairingStore(dataDir);
        const { code } = await store.createCode();
        const { token } = (await store.pair(code, 'Laptop'))!;
        await store.createCode();
        const files = await Promise.all(['clients.json', 'codes.json'].map((name) => readFile(path.join(dataDir, 'pairing', name), 'utf8')));

        expect(files.join('\n')).not.toContain(token);
        expect(files.join('\n')).not.toContain(code.replace('-', ''));
        expect((await store.clients())[0]).not.toHaveProperty('tokenHash');
    });

    it('revokes a browser and removes its data', async () => {
        const store = createPairingStore(dataDir);
        const { client, token } = (await store.pair((await store.createCode()).code, 'Phone'))!;
        await mkdir(path.join(store.clientDir(client.id), 'storage'), { recursive: true });

        expect(await store.revoke(client.id)).toBe(true);
        expect(await store.authenticate(token)).toBeNull();
        expect(await store.isPaired(client.id)).toBe(false);
        expect(existsSync(store.clientDir(client.id))).toBe(false);
        expect(await store.revoke(client.id)).toBe(false);
        expect(await store.revoke('../..')).toBe(false);
    });

    it('sees what another process changed (the command line)', async () => {
        const server = createPairingStore(dataDir);
        const commandLine = createPairingStore(dataDir);
        const { client, token } = (await server.pair((await commandLine.createCode()).code, 'Tablet'))!;

        expect((await commandLine.clients()).map((entry) => entry.id)).toEqual([client.id]);
        await commandLine.revoke(client.id);
        expect(await server.authenticate(token)).toBeNull();
    });
});

describe('pairing store: last seen', () => {
    it('is noted for an open page every few minutes, and says when a browser is gone', async () => {
        const dataDir = await mkdtemp(path.join(os.tmpdir(), 'casa-pairing-'));
        const store = createPairingStore(dataDir);
        const start = new Date('2026-10-15T12:00:00Z');
        const { client } = await store.pairWithoutCode('Tablet', start);

        expect(await store.stillPaired(client.id, new Date('2026-10-15T12:03:00Z'))).toBe(true);
        expect((await store.clients())[0]?.lastSeen).toBe(start.toISOString());
        expect(await store.stillPaired(client.id, new Date('2026-10-15T12:06:00Z'))).toBe(true);
        expect((await store.clients())[0]?.lastSeen).toBe('2026-10-15T12:06:00.000Z');
        await store.revoke(client.id);
        expect(await store.stillPaired(client.id)).toBe(false);
        await rm(dataDir, { recursive: true, force: true });
    });

});

describe('pairing store: roles (casa-server CS-24)', () => {
    it('makes a pairing an admin, keeps a role, and reads pairings from before roles as admins', async () => {
        const dataDir = await mkdtemp(path.join(os.tmpdir(), 'casa-pairing-'));
        const store = createPairingStore(dataDir);
        const { client } = await store.pairWithoutCode('Wall tablet');
        expect(client.role).toBe('admin');

        expect(await store.setRole(client.id, 'reader')).toBe(true);
        expect((await store.clients())[0]?.role).toBe('reader');
        expect(await store.setRole('nobody', 'reader')).toBe(false);
        expect(await store.setName(client.id, 'Hall tablet')).toBe(true);
        expect((await store.clients())[0]).toMatchObject({ name: 'Hall tablet', role: 'reader' });
        expect(await store.setName('nobody', 'Hall tablet')).toBe(false);

        // As clients.json was written before 2026-10-24.
        await writeFile(path.join(dataDir, 'pairing', 'clients.json'), JSON.stringify([{ id: 'a1', name: 'Old browser', paired: '2026-10-15T10:00:00.000Z', lastSeen: '2026-10-15T10:00:00.000Z', tokenHash: 'x' }]));
        expect(await createPairingStore(dataDir).clients()).toEqual([{ id: 'a1', name: 'Old browser', kind: 'browser', role: 'admin', paired: '2026-10-15T10:00:00.000Z', lastSeen: '2026-10-15T10:00:00.000Z' }]);
        await rm(dataDir, { recursive: true, force: true });
    });
});

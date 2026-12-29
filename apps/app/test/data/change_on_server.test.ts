import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockBridge, type Bridge, type HttpRequest } from '@tilez/bridge';
import { CLOUD_PATH, SERVER_PATH, type ServerDashboard } from '../../src/data/casa_server.ts';
import { adoptDashboard, changeOnServer, readSource } from '../../src/data/dashboard.ts';

// What became of the shown dashboard where it is kept (hub-usability.md HB-1, HB-4 to HB-7).

const TEXT = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] })}\n`;

type Listed = Pick<ServerDashboard, 'name' | 'version' | 'id'>;

function hubListing(dashboards: Listed[]) : { bridge: Bridge; requests: HttpRequest[] } {
    const requests: HttpRequest[] = [];
    const entries = dashboards.map((entry) => ({ ...entry, updated: '2026-12-16T10:00:00Z', size: TEXT.length }));
    const bridge = createMockBridge({
        http: async (request) => {
            requests.push(request);

            return { status: 200, body: new TextEncoder().encode(JSON.stringify({ dashboards: entries })), headers: {} };
        },
    });

    return { bridge, requests };
}

const join = async (bridge: Bridge) : Promise<void> => {
    await bridge.storage.write(SERVER_PATH, new TextEncoder().encode(JSON.stringify({ url: 'http://pi.local:8080', token: 't'.repeat(43) })));
};

describe('what became of the shown dashboard', () => {
    beforeEach(() => {
        // A native shell announces itself; without it the app takes itself for a page of the hub.
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });

    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    it('is a newer version, found by asking the hub', async () => {
        const { bridge, requests } = hubListing([{ name: 'Kitchen', version: 'v2', id: 'a1' }, { name: 'Hall', version: 'v1', id: 'b2' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge)).toEqual({ kind: 'newer', source: { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' } });
        expect(requests.map((request) => request.url)).toEqual(['http://pi.local:8080/api/dashboards']);
    });

    it('is nothing when the hub has the same version', async () => {
        const { bridge } = hubListing([{ name: 'Kitchen', version: 'v1', id: 'a1' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge)).toBeUndefined();
    });

    it('is another name, found by its id (HB-6)', async () => {
        const { bridge } = hubListing([{ name: 'Hall', version: 'v1', id: 'a1' }, { name: 'Kitchen', version: 'v9', id: 'c3' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge)).toEqual({ kind: 'renamed', source: { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' }, to: 'Hall' });
    });

    it('is deleted, when the hub has it neither by its id nor by its name (HB-7)', async () => {
        const { bridge } = hubListing([{ name: 'Hall', version: 'v1', id: 'b2' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge)).toEqual({ kind: 'deleted', source: { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' } });
    });

    it('learns its id, from before ids or lost with its file, by its name (HB-5)', async () => {
        const { bridge } = hubListing([{ name: 'Kitchen', version: 'v1', id: 'a1' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1' });
        expect(await changeOnServer(bridge)).toBeUndefined();
        expect(await readSource(bridge)).toEqual({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'lost' });
        expect(await changeOnServer(bridge)).toBeUndefined();
        expect(await readSource(bridge)).toEqual({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });
    });

    it('takes the hub\'s word of a new version of its own dashboard, without asking', async () => {
        const { bridge, requests } = hubListing([]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge, { type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' })).toEqual({ kind: 'newer', source: { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' } });
        expect(await changeOnServer(bridge, { type: 'changed', dashboard: 'Kitchen', version: 'v1', id: 'a1' })).toBeUndefined();
        expect(await changeOnServer(bridge, { type: 'changed', dashboard: 'Hall', version: 'v2', id: 'b2' })).toBeUndefined();
        expect(await changeOnServer(bridge, { type: 'deleted', dashboard: 'Hall', id: 'b2' })).toBeUndefined();
        expect(requests).toEqual([]);
    });

    it('asks the hub what became of it, on its word of a rename or a delete of it', async () => {
        const { bridge, requests } = hubListing([{ name: 'Hall', version: 'v1', id: 'a1' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await changeOnServer(bridge, { type: 'renamed', dashboard: 'Hall', from: 'Kitchen', id: 'a1' })).toEqual({ kind: 'renamed', source: { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' }, to: 'Hall' });
        expect(requests).toHaveLength(1);
    });

    it('is found by a tab whose other tab, at the same address, saved the dashboard (HB-3)', async () => {
        const { bridge: first } = hubListing([{ name: 'Kitchen', version: 'v2', id: 'a1' }]);
        // Two tabs at /dash/kitchen: their pages share the browser's storage, not their bridge.
        const second: Bridge = { ...first };

        await join(first);
        await adoptDashboard(first, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });
        expect(await readSource(second)).toEqual({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        // The second tab saves.
        await adoptDashboard(second, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v2', id: 'a1' });

        expect(await readSource(first)).toEqual({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });
        expect(await changeOnServer(first, { type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' })).toMatchObject({ kind: 'newer' });
        expect(await changeOnServer(second, { type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' })).toBeUndefined();
    });

    it('is nothing for a dashboard from elsewhere, or not saved there yet', async () => {
        const { bridge, requests } = hubListing([{ name: 'Hall', version: 'v2' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'device', name: 'Kitchen' });
        expect(await changeOnServer(bridge)).toBeUndefined();

        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen' });
        expect(await changeOnServer(bridge)).toBeUndefined();
        expect(requests).toEqual([]);
    });

    it('is not deleted where the store gives no ids: a dashboard renamed there would look deleted', async () => {
        const { bridge } = hubListing([{ name: 'Hall', version: 'v1' }]);

        await join(bridge);
        await adoptDashboard(bridge, TEXT, { kind: 'casa', name: 'Kitchen', version: 'v1' });

        expect(await changeOnServer(bridge)).toBeUndefined();
    });

    it('follows Tilez Cloud\'s dashboards by their ids too, without word from it (QHB-2)', async () => {
        const { bridge, requests } = hubListing([{ name: 'Hall', version: 'v1', id: 'a1' }]);

        await bridge.storage.write(CLOUD_PATH, new TextEncoder().encode(JSON.stringify({ url: 'https://cloud.example', token: 't'.repeat(43) })));
        await adoptDashboard(bridge, TEXT, { kind: 'cloud', name: 'Kitchen', version: 'v1', id: 'a1' });

        // The hub's word is not of Tilez Cloud's dashboards.
        expect(await changeOnServer(bridge, { type: 'changed', dashboard: 'Kitchen', version: 'v2' })).toBeUndefined();
        expect(requests).toEqual([]);

        expect(await changeOnServer(bridge)).toEqual({ kind: 'renamed', source: { kind: 'cloud', name: 'Kitchen', version: 'v1', id: 'a1' }, to: 'Hall' });
        expect(requests.map((request) => request.url)).toEqual(['https://cloud.example/api/dashboards']);
    });
});

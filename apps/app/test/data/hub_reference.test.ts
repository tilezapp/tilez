import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { DASHBOARD_PATH, DashboardDeletedError, adoptDashboard, readCachedDashboardText, readSource, startingDashboard } from '../../src/data/dashboard.ts';

// A browser keeps no copy of the hub's dashboards (hub-usability.md HB-8): it loads them from the hub,
// by their reference, each time; an app keeps one, to start without the hub.

const textOf = (screen: string) : string => `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: screen, tiles: [] }] })}\n`;

interface Kept {
    name: string;
    id: string;
    text: string;
}

/** The hub that served the page, as the page's `fetch` reaches it. */
function hubServing(dashboards: Kept[]) : string[] {
    const asked: string[] = [];

    vi.stubGlobal('fetch', async (path: string) => {
        asked.push(path);

        if (path === '/api/dashboards') {
            const entries = dashboards.map(({ name, id, text }) => ({ name, id, version: `v-${text.length}`, updated: '2026-12-16T10:00:00Z', size: text.length }));

            return new Response(JSON.stringify({ dashboards: entries }), { status: 200 });
        }

        const found = dashboards.find((entry) => path === `/api/dashboards/${encodeURIComponent(entry.name)}`);

        return found
            ? new Response(found.text, { status: 200, headers: { etag: `"v-${found.text.length}"`, 'tilez-dashboard-id': found.id } })
            : new Response('{"error":"No such dashboard."}', { status: 404 });
    });

    return asked;
}

describe('a browser and the hub\'s dashboards', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('keeps no copy in its storage, only the page does, in memory', async () => {
        const bridge = createMockBridge();

        await adoptDashboard(bridge, textOf('Main'), { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(await bridge.storage.read(DASHBOARD_PATH)).toBeNull();
        expect(await readCachedDashboardText(bridge)).toBe(textOf('Main'));
    });

    it('starts from the hub, by the dashboard\'s id, after a rename too', async () => {
        const bridge = createMockBridge();
        const asked = hubServing([{ name: 'Hall', id: 'a1', text: textOf('Upstairs') }]);

        await bridge.storage.write('dashboard-source.json', new TextEncoder().encode(JSON.stringify({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' })));

        const started = await startingDashboard(createMockBridgeLike(bridge));

        expect(started?.screens[0]?.name).toBe('Upstairs');
        expect(asked).toEqual(['/api/dashboards', '/api/dashboards/Hall']);
        expect(await bridge.storage.read(DASHBOARD_PATH)).toBeNull();
    });

    it('says the dashboard was deleted when the hub has it neither by its id nor by its name', async () => {
        const bridge = createMockBridge();

        hubServing([{ name: 'Office', id: 'b2', text: textOf('Main') }]);
        await bridge.storage.write('dashboard-source.json', new TextEncoder().encode(JSON.stringify({ kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' })));

        await expect(startingDashboard(createMockBridgeLike(bridge))).rejects.toBeInstanceOf(DashboardDeletedError);
    });
});

describe('an app and the hub\'s dashboards', () => {
    beforeEach(() => {
        // A native shell announces itself; without it the app takes itself for a page of the hub.
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });

    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    it('keeps one copy in its storage, and starts from it without the hub', async () => {
        const bridge = createMockBridge();

        await adoptDashboard(bridge, textOf('Main'), { kind: 'casa', name: 'Kitchen', version: 'v1', id: 'a1' });

        expect(new TextDecoder().decode((await bridge.storage.read(DASHBOARD_PATH)) ?? new Uint8Array())).toBe(textOf('Main'));
        // Another page of it, as at the next start: from the copy, the hub not asked.
        expect((await startingDashboard(createMockBridgeLike(bridge)))?.screens[0]?.name).toBe('Main');
        expect(await readSource(bridge)).toMatchObject({ kind: 'casa', name: 'Kitchen', id: 'a1' });
    });
});

/** The same storage, as a new page's bridge has it: nothing kept in memory from the one before. */
function createMockBridgeLike(bridge: ReturnType<typeof createMockBridge>) : ReturnType<typeof createMockBridge> {
    return { ...bridge };
}

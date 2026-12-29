import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { CLOUD_PATH, SERVER_PATH } from '../../src/data/casa_server.ts';
import { writeDeviceDashboard } from '../../src/data/device_store.ts';
import { readStoreSettings, settleNewDashboardPlace, writeStoreSettings } from '../../src/data/stores.ts';

// Where a new dashboard goes (docs/specs/accounts-and-storage.md AS-10, the owner's QAS-1: where the
// others are): the storage with the most dashboards, this device included; Tilez Cloud, then the
// hub on a tie.

// A native shell, as it announces itself; without `casaHost` the app takes itself for a hub's page.
beforeAll(() => {
    (globalThis as { casaHost?: unknown }).casaHost = { shell: 'test' };
});

afterAll(() => {
    delete (globalThis as { casaHost?: unknown }).casaHost;
});

const HUB = 'http://hub.example';
const CLOUD = 'https://cloud.example';

/** A device linked to the places given, each holding that many dashboards; `null`: it does not answer. */
async function device(places: { hub?: number | null; cloud?: number | null }) {
    const bridge = createMockBridge({
        http: async (request) => {
            const { origin, pathname } = new URL(request.url);
            const count = origin === HUB ? places.hub : places.cloud;

            if (pathname !== '/api/dashboards' || count === null || count === undefined) {
                return { status: 503, body: new TextEncoder().encode('{"error":"down"}'), headers: {} };
            }

            const dashboards = Array.from({ length: count }, (_, index) => ({ name: `D${index}` }));

            return { status: 200, body: new TextEncoder().encode(JSON.stringify({ dashboards })), headers: {} };
        },
    });
    const keep = (path: string, url: string) => bridge.storage.write(path, new TextEncoder().encode(JSON.stringify({ url, token: 't'.repeat(43) })));

    if (places.hub !== undefined) {
        await keep(SERVER_PATH, HUB);
    }

    if (places.cloud !== undefined) {
        await keep(CLOUD_PATH, CLOUD);
    }

    await writeStoreSettings(bridge, { current: 'device', url: { url: 'https://example.com/d.json' } });

    return bridge;
}

describe('where a new dashboard goes', () => {
    it('is this device while nothing else is linked', async () => {
        expect(await settleNewDashboardPlace(await device({}))).toBe('device');
    });

    it('is the hub or Tilez Cloud once linked, unless this device holds more', async () => {
        expect(await settleNewDashboardPlace(await device({ hub: 0 }))).toBe('casa');
        expect(await settleNewDashboardPlace(await device({ cloud: 0 }))).toBe('cloud');

        const holding = await device({ cloud: 0 });

        await writeDeviceDashboard(holding, 'Demo', '{}');
        expect(await settleNewDashboardPlace(holding)).toBe('device');
        expect(await settleNewDashboardPlace(await device({ cloud: 1 }))).toBe('cloud');
    });

    it('is the one with more dashboards when both are linked, Tilez Cloud on a tie', async () => {
        expect(await settleNewDashboardPlace(await device({ hub: 3, cloud: 1 }))).toBe('casa');
        expect(await settleNewDashboardPlace(await device({ hub: 1, cloud: 3 }))).toBe('cloud');
        expect(await settleNewDashboardPlace(await device({ hub: 2, cloud: 2 }))).toBe('cloud');
        // One not answering counts as having none.
        expect(await settleNewDashboardPlace(await device({ hub: null, cloud: 1 }))).toBe('cloud');
    });

    it('is kept in the settings, the web address with it', async () => {
        const bridge = await device({ hub: 1 });

        await settleNewDashboardPlace(bridge);
        expect(await readStoreSettings(bridge)).toEqual({ current: 'casa', url: { url: 'https://example.com/d.json' } });
    });
});

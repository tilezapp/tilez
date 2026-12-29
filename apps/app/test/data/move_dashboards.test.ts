import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { CLOUD_PATH } from '../../src/data/casa_server.ts';
import { adoptDashboard, readSource } from '../../src/data/dashboard.ts';
import { listDeviceDashboards, writeDeviceDashboard } from '../../src/data/device_store.ts';
import { moveFromDevice } from '../../src/data/move_dashboards.ts';
import { readStartDashboard, writeStartDashboard } from '../../src/data/start_dashboard.ts';

// Moving this device's dashboards to Tilez Cloud once it is linked (docs/specs/accounts-and-storage.md
// AS-12, AS-15): copied there, then gone from this device; the one shown and the start follow.

// A native shell, as it announces itself; without `casaHost` the app takes itself for a hub's page.
beforeAll(() => {
    (globalThis as { casaHost?: unknown }).casaHost = { shell: 'test' };
});

afterAll(() => {
    delete (globalThis as { casaHost?: unknown }).casaHost;
});

const encode = (text: string) : Uint8Array => new TextEncoder().encode(text);
const file = (screen: string) : string => `${JSON.stringify({ schemaVersion: 4, grid: { columns: 4 }, connections: {}, screens: [{ name: screen, tiles: [] }] }, null, 2)}\n`;

/** A device linked to a stand-in Tilez Cloud that keeps the dashboards it is sent, and has `taken` already. */
async function setup(taken: Record<string, string> = {}) {
    const kept = new Map(Object.entries(taken));
    const bridge = createMockBridge({
        http: async (request) => {
            const path = decodeURIComponent(new URL(request.url).pathname);
            const reply = (status: number, value: unknown, headers: Record<string, string> = {}) => ({ status, body: encode(typeof value === 'string' ? value : JSON.stringify(value)), headers });

            if (path === '/api/server') {
                return reply(200, { kind: 'tilez-cloud', version: 'test', offers: ['dashboards', 'secrets'], signIn: ['code'] });
            }

            const name = path.slice('/api/dashboards/'.length);

            if (request.method === 'PUT') {
                if (kept.has(name)) {
                    return reply(412, { version: 'v0' });
                }

                kept.set(name, new TextDecoder().decode(request.body ?? undefined));

                return reply(201, { version: 'v1' });
            }

            const text = kept.get(name);

            return text === undefined ? reply(404, { error: 'not found' }) : reply(200, text, { etag: '"v1"' });
        },
    });

    await bridge.storage.write(CLOUD_PATH, encode(JSON.stringify({ url: 'https://cloud.example', token: 't'.repeat(43) })));

    return { bridge, kept };
}

describe('moving this device\'s dashboards', () => {
    it('copies them there and removes them here; a taken name stays here', async () => {
        const { bridge, kept } = await setup({ Hall: file('Theirs') });

        await writeDeviceDashboard(bridge, 'Kitchen', file('Kitchen'));
        await writeDeviceDashboard(bridge, 'Hall', file('Mine'));
        await writeDeviceDashboard(bridge, 'Garage', file('Garage'));

        const result = await moveFromDevice(bridge, ['Kitchen', 'Hall'], 'cloud');

        expect(result).toMatchObject({ moved: ['Kitchen'], kept: ['Hall'] });
        expect(kept.get('Kitchen')).toBe(file('Kitchen'));
        expect(kept.get('Hall')).toBe(file('Theirs'));
        // Not ticked: left alone.
        expect((await listDeviceDashboards(bridge)).sort()).toEqual(['Garage', 'Hall']);
    });

    it('takes the dashboard shown and the one that opens at start along', async () => {
        const { bridge } = await setup();

        await writeDeviceDashboard(bridge, 'Kitchen', file('Kitchen'));
        await adoptDashboard(bridge, file('Kitchen'), { kind: 'device', name: 'Kitchen' });
        await writeStartDashboard(bridge, { kind: 'device', name: 'Kitchen' });

        const result = await moveFromDevice(bridge, ['Kitchen'], 'cloud');

        expect(result.shown?.screens[0]?.name).toBe('Kitchen');
        expect(await readSource(bridge)).toMatchObject({ kind: 'cloud', name: 'Kitchen' });
        expect(await readStartDashboard(bridge)).toEqual({ kind: 'cloud', name: 'Kitchen' });
    });
});

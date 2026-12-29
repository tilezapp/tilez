import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { CLOUD_PATH, SERVER_PATH, serverLink } from '../../src/data/casa_server.ts';
import { SOURCE_PATH } from '../../src/data/dashboard.ts';
import { deviceFileOf, freeDeviceName, listDeviceDashboards, nameOfDeviceFile, readDeviceDashboard, writeDeviceDashboard } from '../../src/data/device_store.ts';
import { availableStores, changeInStore, copyToStore, listStore, readStoreSettings, writeStoreSettings } from '../../src/data/stores.ts';

// Without `casaHost` the app takes itself for a page of the Tilez Hub; these tests are a native
// shell, which announces itself as the Electron, Android and iOS shells do.
beforeAll(() => {
    (globalThis as { casaHost?: unknown }).casaHost = { shell: 'test' };
});

afterAll(() => {
    delete (globalThis as { casaHost?: unknown }).casaHost;
});

const encode = (text: string) : Uint8Array => new TextEncoder().encode(text);
const file = (screen: string) : string => `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, connections: {}, screens: [{ name: screen, tiles: [] }] })}\n`;

describe('dashboards on this device', () => {
    it('keep names that storage paths cannot hold, and give them back', () => {
        expect(deviceFileOf('Kitchen tablet')).toBe('dashboards/Kitchen_20tablet.json');
        expect(deviceFileOf('a_b')).toBe('dashboards/a_5Fb.json');
        for (const name of ['Kitchen tablet', 'a_b', 'v1.2', 'phone-2', 'X']) {
            expect(nameOfDeviceFile(deviceFileOf(name))).toBe(name);
        }
        expect(nameOfDeviceFile('dashboards/sub/x.json')).toBeUndefined();
        expect(nameOfDeviceFile('dashboard.json')).toBeUndefined();
    });

    it('are listed by name, and a free name is found whatever the case', async () => {
        const bridge = createMockBridge();
        await writeDeviceDashboard(bridge, 'Kitchen tablet', file('A'));
        await writeDeviceDashboard(bridge, 'Hall', file('B'));
        await bridge.storage.write('dashboard.json', encode(file('C')));

        expect(await listDeviceDashboards(bridge)).toEqual(['Hall', 'Kitchen tablet']);
        expect(await freeDeviceName(bridge, 'kitchen TABLET')).toBe('kitchen TABLET 2');
        expect(await freeDeviceName(bridge, 'Office')).toBe('Office');
    });
});

describe('stores', () => {
    it('list Tilez Cloud beside the Tilez Hub, each with its own pairing (ST-10)', async () => {
        const bridge = createMockBridge();
        await bridge.storage.write(SERVER_PATH, encode(JSON.stringify({ url: 'https://casa.example', token: 'h'.repeat(43) })));
        await bridge.storage.write(CLOUD_PATH, encode(JSON.stringify({ url: 'https://cloud.tilezapp.com', token: 'c'.repeat(43) })));

        const stores = await availableStores(bridge);
        expect(stores.map((store) => [store.kind, store.title, store.detail])).toEqual([
            ['device', 'This device', undefined],
            ['casa', 'Tilez Hub', 'https://casa.example'],
            ['cloud', 'Tilez Cloud', 'https://cloud.tilezapp.com'],
        ]);
        expect(await serverLink(bridge, 'cloud')).toEqual({ kind: 'app', url: 'https://cloud.tilezapp.com', token: 'c'.repeat(43) });
        expect(await serverLink(bridge)).toEqual({ kind: 'app', url: 'https://casa.example', token: 'h'.repeat(43) });

        await writeStoreSettings(bridge, { current: 'cloud' });
        expect(await readStoreSettings(bridge)).toEqual({ current: 'cloud', url: undefined });
    });

    it('are this device by default, and follow where the dashboard came from on a device set up before them', async () => {
        const bridge = createMockBridge();
        expect(await readStoreSettings(bridge)).toEqual({ current: 'device' });

        await bridge.storage.write(SOURCE_PATH, encode(JSON.stringify({ kind: 'url', url: 'https://example.com/d.json', authorization: 'Bearer x' })));
        expect(await readStoreSettings(bridge)).toEqual({ current: 'url', url: { url: 'https://example.com/d.json', authorization: 'Bearer x' } });

        await writeStoreSettings(bridge, { current: 'device', url: { url: 'https://example.com/d.json' } });
        expect(await readStoreSettings(bridge)).toEqual({ current: 'device', url: { url: 'https://example.com/d.json' } });
    });

    it('lists this device, the paired server and the web address, which is read-only', async () => {
        const bridge = createMockBridge();
        expect((await availableStores(bridge)).map((store) => store.kind)).toEqual(['device']);

        await bridge.storage.write(SERVER_PATH, encode(JSON.stringify({ url: 'https://casa.example', token: 't'.repeat(43) })));
        await writeStoreSettings(bridge, { current: 'casa', url: { url: 'https://example.com/d.json' } });
        expect(await availableStores(bridge)).toEqual([
            { kind: 'device', title: 'This device', isWritable: true },
            { kind: 'casa', title: 'Tilez Hub', detail: 'https://casa.example', isWritable: true },
            { kind: 'url', title: 'Web address', detail: 'https://example.com/d.json', isWritable: false },
        ]);
        expect(await listStore(bridge, 'url')).toEqual([{ name: 'https://example.com/d.json' }]);
    });

    it('copy a dashboard to this device, not over one with that name (DB-7)', async () => {
        const bridge = createMockBridge({ http: async () => ({ status: 200, body: encode(file('From the web')) }) });
        await writeStoreSettings(bridge, { current: 'url', url: { url: 'https://example.com/d.json' } });

        expect(await copyToStore(bridge, { kind: 'url', name: 'https://example.com/d.json' }, { kind: 'device', name: 'Web copy' })).toBe(true);
        expect(await readDeviceDashboard(bridge, 'Web copy')).toBe(file('From the web'));
        expect(await copyToStore(bridge, { kind: 'device', name: 'Web copy' }, { kind: 'device', name: 'web COPY' })).toBe(false);
        expect(await copyToStore(bridge, { kind: 'device', name: 'Web copy' }, { kind: 'device', name: 'Second' })).toBe(true);
        expect(await listDeviceDashboards(bridge)).toEqual(['Second', 'Web copy']);
        // Nothing this device shows changed.
        expect(await bridge.storage.read(SOURCE_PATH)).toBeNull();
    });

    it('change a dashboard on this device without changing what the device shows (L-14)', async () => {
        const bridge = createMockBridge();
        await writeDeviceDashboard(bridge, 'Phone', file('A'));

        await changeInStore(bridge, 'device', 'Phone', (text) => text.replace('"A"', '"B"'));
        expect(await readDeviceDashboard(bridge, 'Phone')).toBe(file('B'));
        expect(await bridge.storage.read(SOURCE_PATH)).toBeNull();
        await expect(changeInStore(bridge, 'device', 'Gone', (text) => text)).rejects.toThrow('not there');
    });

    it('refuse to copy what is not a valid dashboard', async () => {
        const bridge = createMockBridge({ http: async () => ({ status: 200, body: encode('{"screens": 1}') }) });
        await writeStoreSettings(bridge, { current: 'url', url: { url: 'https://example.com/d.json' } });

        await expect(copyToStore(bridge, { kind: 'url', name: 'https://example.com/d.json' }, { kind: 'device', name: 'Broken' })).rejects.toThrow('is not valid');
        expect(await listDeviceDashboards(bridge)).toEqual([]);
    });
});

import { describe, expect, it } from 'vitest';
import { createMockBridge, type HttpRequest } from '@tilez/bridge';
import {
    DASHBOARD_PATH,
    SOURCE_PATH,
    adoptDashboard,
    checkSourceUrl,
    describeSource,
    isUnencryptedUrl,
    loadFromDevice,
    moveLegacyDashboard,
    loadFromUrl,
    readCachedDashboard,
    readSource,
    reloadDashboard,
    startingDashboard,
} from '../../src/data/dashboard.ts';
import { listDeviceDashboards, readDeviceDashboard, writeDeviceDashboard } from '../../src/data/device_store.ts';

const encode = (text: string) : Uint8Array => new TextEncoder().encode(text);
const dashboardText = (label: string) : string =>
    JSON.stringify({
        schemaVersion: 1,
        connections: { hubitat: { driver: 'hubitat', config: { host: '10.0.0.5', appId: 1, token: 'tok' } } },
        screens: [{ name: 'Main', tiles: [{ type: 'light', label, layout: { x: 1, y: 1, width: 5, height: 5 }, dataSource: { connection: 'hubitat', params: { device: 7 } } }] }],
    });
const labelOf = (dashboard: Awaited<ReturnType<typeof readCachedDashboard>>) : string | undefined => dashboard?.screens[0]?.tiles[0]?.label;

/** A bridge whose web server answers with `answer`; requests are recorded. */
function setup(answer: () => { status: number; body: string }) {
    const requests: HttpRequest[] = [];
    const bridge = createMockBridge({
        http: async (request) => {
            requests.push(request);
            const { status, body } = answer();

            return { status, body: encode(body) };
        },
    });

    return { bridge, requests };
}

describe('the dashboard source', () => {
    it('loads from a web address with its authorization, and keeps the copy and the source', async () => {
        const { bridge, requests } = setup(() => ({ status: 200, body: dashboardText('Office') }));
        const source = { kind: 'url' as const, url: 'https://casa.example/dashboard.json', authorization: 'Bearer abc' };

        expect(labelOf(await loadFromUrl(bridge, source))).toBe('Office');
        expect(requests[0]).toMatchObject({ method: 'GET', url: 'https://casa.example/dashboard.json', headers: { authorization: 'Bearer abc' } });
        expect(labelOf(await readCachedDashboard(bridge))).toBe('Office');
        expect(await readSource(bridge)).toEqual(source);
    });

    it('reloads from the source, and keeps the copy when the source fails or serves a broken file', async () => {
        let answer = { status: 200, body: dashboardText('Office') };
        const { bridge } = setup(() => answer);
        await loadFromUrl(bridge, { kind: 'url', url: 'http://casa.lan/dashboard.json' });

        answer = { status: 200, body: dashboardText('Kitchen') };
        expect(labelOf(await reloadDashboard(bridge))).toBe('Kitchen');

        answer = { status: 503, body: '' };
        await expect(reloadDashboard(bridge)).rejects.toThrow('http://casa.lan/dashboard.json answered 503.');
        answer = { status: 200, body: '{"schemaVersion": 1, "screens": []}' };
        await expect(reloadDashboard(bridge)).rejects.toThrow('The dashboard from http://casa.lan/dashboard.json is not valid.');
        expect(labelOf(await readCachedDashboard(bridge))).toBe('Kitchen');
    });

    it('loads a dashboard kept on this device, and again on a reload', async () => {
        const { bridge, requests } = setup(() => ({ status: 500, body: '' }));
        await writeDeviceDashboard(bridge, 'Hall tablet', dashboardText('Hall'));

        expect(labelOf(await loadFromDevice(bridge, 'Hall tablet'))).toBe('Hall');
        expect(await readSource(bridge)).toEqual({ kind: 'device', name: 'Hall tablet' });

        await writeDeviceDashboard(bridge, 'Hall tablet', dashboardText('Hall 2'));
        expect(labelOf(await reloadDashboard(bridge))).toBe('Hall 2');
        expect(requests).toEqual([]);
        await expect(loadFromDevice(bridge, 'Nowhere')).rejects.toThrow('There is no dashboard called "Nowhere" on this device.');
    });

    it('stores nothing that does not validate', async () => {
        const { bridge } = setup(() => ({ status: 500, body: '' }));

        await expect(adoptDashboard(bridge, '{ "dataServices": [] }', { kind: 'device', name: 'Old' })).rejects.toThrow('is not valid');
        expect(await bridge.storage.read(DASHBOARD_PATH)).toBeNull();
        expect(await bridge.storage.read(SOURCE_PATH)).toBeNull();
        await expect(reloadDashboard(bridge)).rejects.toThrow('This device has no dashboard yet');
    });

    it('keeps the one dashboard of before the stores on this device, under a name', async () => {
        const encode = (value: unknown) : Uint8Array => new TextEncoder().encode(JSON.stringify(value));

        // From a file: named after it.
        const fromFile = setup(() => ({ status: 500, body: '' })).bridge;
        await fromFile.storage.write(DASHBOARD_PATH, new TextEncoder().encode(dashboardText('Hall')));
        await fromFile.storage.write(SOURCE_PATH, encode({ kind: 'file', name: 'casa-hall.json' }));
        expect(labelOf(await startingDashboard(fromFile))).toBe('Hall');
        expect(await readSource(fromFile)).toEqual({ kind: 'device', name: 'casa-hall' });
        expect(await readDeviceDashboard(fromFile, 'casa-hall')).toBe(dashboardText('Hall'));

        // Made here, or with no source at all: "My dashboard", or the next free name.
        const made = setup(() => ({ status: 500, body: '' })).bridge;
        await writeDeviceDashboard(made, 'My dashboard', dashboardText('Other'));
        await made.storage.write(DASHBOARD_PATH, new TextEncoder().encode(dashboardText('Made')));
        await made.storage.write(SOURCE_PATH, encode({ kind: 'local' }));
        await moveLegacyDashboard(made);
        expect(await readSource(made)).toEqual({ kind: 'device', name: 'My dashboard 2' });
        expect(await listDeviceDashboards(made)).toEqual(['My dashboard', 'My dashboard 2']);

        const none = setup(() => ({ status: 500, body: '' })).bridge;
        await none.storage.write(DASHBOARD_PATH, new TextEncoder().encode(dashboardText('Old')));
        await moveLegacyDashboard(none);
        expect(await readSource(none)).toEqual({ kind: 'device', name: 'My dashboard' });

        // Once only: a dashboard from elsewhere is left as it is.
        await moveLegacyDashboard(none);
        expect(await listDeviceDashboards(none)).toEqual(['My dashboard']);
    });

    it('starts from the copy, loads a stored web address when the copy is gone, and is a first start without either', async () => {
        const { bridge, requests } = setup(() => ({ status: 200, body: dashboardText('Office') }));
        expect(await startingDashboard(bridge)).toBeUndefined();

        await loadFromUrl(bridge, { kind: 'url', url: 'https://casa.example/d.json' });
        expect(labelOf(await startingDashboard(bridge))).toBe('Office');
        expect(requests).toHaveLength(1);

        await bridge.storage.remove(DASHBOARD_PATH);
        expect(labelOf(await startingDashboard(bridge))).toBe('Office');
        expect(requests).toHaveLength(2);
        expect(labelOf(await readCachedDashboard(bridge))).toBe('Office');

        // One kept on this device is read from there when its copy is gone.
        await writeDeviceDashboard(bridge, 'Hall', dashboardText('Hall'));
        await loadFromDevice(bridge, 'Hall');
        await bridge.storage.remove(DASHBOARD_PATH);
        expect(labelOf(await startingDashboard(bridge))).toBe('Hall');
    });

    it('accepts http and https addresses, and says when one is not encrypted', () => {
        expect(checkSourceUrl('https://casa.example/d.json')).toBeUndefined();
        expect(checkSourceUrl('ftp://casa.example/d.json')).toBe('The address must start with http:// or https://.');
        expect(checkSourceUrl('casa.example')).toBe('This is not a web address.');
        expect(isUnencryptedUrl('HTTP://casa.lan/d.json')).toBe(true);
        expect(isUnencryptedUrl('https://casa.example/d.json')).toBe(false);
        expect(describeSource({ kind: 'url', url: 'https://casa.example/d.json', authorization: 'Bearer secret' })).toBe('https://casa.example/d.json');
    });
});

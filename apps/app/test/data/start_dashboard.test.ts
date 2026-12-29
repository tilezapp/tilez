import { describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { SOURCE_PATH } from '../../src/data/dashboard.ts';
import { isSameDashboard, launchAction, readStartDashboard, START_PATH, writeStartDashboard } from '../../src/data/start_dashboard.ts';

// What the app opens at launch (accounts-and-storage AS-8, AS-23).

const encode = (value: unknown) : Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('the dashboard that opens at start', () => {
    it('keeps a device that shows a dashboard on it, once, when it is updated to Home (AS-23)', async () => {
        const bridge = createMockBridge();
        await bridge.storage.write(SOURCE_PATH, encode({ kind: 'casa', name: 'main-phone', version: '7' }));

        expect(await readStartDashboard(bridge)).toEqual({ kind: 'casa', name: 'main-phone' });
        expect(JSON.parse(new TextDecoder().decode((await bridge.storage.read(START_PATH)) ?? undefined))).toEqual({ dashboard: { kind: 'casa', name: 'main-phone' } });

        // The device shows another one later: the start stays the one set.
        await bridge.storage.write(SOURCE_PATH, encode({ kind: 'device', name: 'Kitchen' }));
        expect(await readStartDashboard(bridge)).toEqual({ kind: 'casa', name: 'main-phone' });
    });

    it('opens Home on a device with no dashboard yet, and after the start is turned off (AS-8)', async () => {
        const bridge = createMockBridge();

        expect(await readStartDashboard(bridge)).toBeNull();

        // A dashboard made later does not become the start by itself.
        await bridge.storage.write(SOURCE_PATH, encode({ kind: 'device', name: 'My home' }));
        expect(await readStartDashboard(bridge)).toBeNull();

        await writeStartDashboard(bridge, { kind: 'device', name: 'My home' });
        expect(await readStartDashboard(bridge)).toEqual({ kind: 'device', name: 'My home' });
        await writeStartDashboard(bridge, null);
        expect(await readStartDashboard(bridge)).toBeNull();
    });

    it('takes a web address by its address', async () => {
        const bridge = createMockBridge();
        await bridge.storage.write(SOURCE_PATH, encode({ kind: 'url', url: 'https://example.com/d.json' }));

        expect(await readStartDashboard(bridge)).toEqual({ kind: 'url', name: 'https://example.com/d.json' });
        expect(isSameDashboard({ kind: 'url', name: 'https://example.com/d.json' }, { kind: 'url', name: 'https://example.com/d.json' })).toBe(true);
        expect(isSameDashboard({ kind: 'device', name: 'A' }, { kind: 'casa', name: 'A' })).toBe(false);
        expect(isSameDashboard(null, { kind: 'device', name: 'A' })).toBe(false);
    });

    it('decides the launch at a shell\'s start (/dash): Home, the start\'s dashboard, or as it is', () => {
        const kitchen = { kind: 'device' as const, name: 'Kitchen' };
        const main = { kind: 'casa' as const, name: 'main' };

        expect(launchAction('/dash', null, kitchen)).toEqual({ kind: 'home' });
        // No dashboard yet: the first start.
        expect(launchAction('/dash', null, undefined)).toEqual({ kind: 'stay' });
        expect(launchAction('/dash', main, main)).toEqual({ kind: 'stay' });
        expect(launchAction('/dash', main, kitchen)).toEqual({ kind: 'open', dashboard: main });
        // Opened at another page (the settings, Home): nothing changes.
        expect(launchAction('/settings', null, kitchen)).toEqual({ kind: 'stay' });
        expect(launchAction('/home', main, kitchen)).toEqual({ kind: 'stay' });
    });
});

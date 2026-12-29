import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBridgeClient, runConformance, type Bridge, type FrameTransport } from '@tilez/bridge';
import { startConformanceServer, type ConformanceServer } from '../src/conformance_server.ts';
import { createNodeBridgeHost, type NodeBridgeHost } from '../src/host.ts';

// The conformance suite against the Node host (Electron and the companion server), in-process.

describe('conformance: Node host', () => {
    let server: ConformanceServer;
    let storageRoot: string;
    let bridge: Bridge;
    let host: NodeBridgeHost;
    const logged: string[] = [];

    beforeAll(async () => {
        server = await startConformanceServer();
        storageRoot = await mkdtemp(path.join(os.tmpdir(), 'casa-conformance-'));
        let toApp: (frame: Uint8Array) => void = () => {};
        host = createNodeBridgeHost((frame) => setImmediate(() => toApp(frame)), { storageRoot, log: (message) => logged.push(message) });
        const transport: FrameTransport = {
            post: (frame) => setImmediate(() => host.receive(frame)),
            onFrame(listener) {
                toApp = listener;

                return () => {};
            },
        };
        bridge = createBridgeClient(transport);
    });

    afterAll(async () => {
        host.closeAll();
        await server.close();
        await rm(storageRoot, { recursive: true, force: true });
    });

    it('passes every case', async () => {
        const results = await runConformance(bridge, server.target, { soakSeconds: 2 });
        const failed = results.filter((result) => !result.ok).map((result) => `${result.name}: ${result.detail}`);

        expect(failed).toEqual([]);
        expect(results.length).toBeGreaterThan(15);
    }, 60_000);

    it('keeps one whole file when two writes of it run at once', async () => {
        // Found on 2026-10-16: two writes in the same millisecond shared a temporary file and mixed.
        const long = new TextEncoder().encode('x'.repeat(5000));
        const short = new TextEncoder().encode('y'.repeat(3000));
        // Both in the same millisecond, as they were then.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_760_000_000_000);
        try {
            await Promise.all([bridge.storage.write('race.txt', long), bridge.storage.write('race.txt', short)]);
        } finally {
            clock.mockRestore();
        }

        const kept = new TextDecoder().decode((await bridge.storage.read('race.txt'))!);
        expect([long.length, short.length]).toContain(kept.length);
        expect(new Set(kept).size).toBe(1);
        expect((await bridge.storage.list('')).filter((name) => name.includes('~'))).toEqual([]);
    });

    it('removes a folder with its last file, and only then', async () => {
        // The Mac, 2026-10-17: removing an installed driver left its folder behind, empty.
        await bridge.storage.write('drivers/demo/driver.json', new TextEncoder().encode('{}'));
        await bridge.storage.write('drivers/demo/driver.js', new TextEncoder().encode('x'));
        await bridge.storage.write('drivers/other/driver.js', new TextEncoder().encode('y'));

        await bridge.storage.remove('drivers/demo/driver.json');
        expect((await readdir(path.join(storageRoot, 'drivers'))).sort()).toEqual(['demo', 'other']);

        await bridge.storage.remove('drivers/demo/driver.js');
        expect(await readdir(path.join(storageRoot, 'drivers'))).toEqual(['other']);

        await bridge.storage.remove('drivers/other/driver.js');
        expect((await readdir(storageRoot)).includes('drivers')).toBe(false);

        await bridge.storage.write('drivers/demo/driver.js', new TextEncoder().encode('again'));
        expect(new TextDecoder().decode((await bridge.storage.read('drivers/demo/driver.js'))!)).toBe('again');
        await bridge.storage.remove('drivers/demo/driver.js');
    });

    it('logs nothing that holds a credential', () => {
        expect(logged.filter((line) => line.includes('conformance-secret'))).toEqual([]);
    });

    it('delivers lifecycle events', () => {
        const seen: string[] = [];
        bridge.lifecycle.onBackground(() => seen.push('background'));

        return new Promise<void>((resolve) => {
            bridge.lifecycle.onForeground(() => {
                seen.push('foreground');
                expect(seen).toEqual(['background', 'foreground']);
                resolve();
            });
            host.lifecycle('background');
            host.lifecycle('foreground');
        });
    });
});

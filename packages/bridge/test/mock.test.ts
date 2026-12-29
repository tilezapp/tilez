import { describe, expect, it } from 'vitest';
import { createMockBridge } from '../src/mock.ts';

describe('mock bridge', () => {
    it('stores secrets without exposing a read operation', async () => {
        const bridge = createMockBridge();
        await bridge.vault.set('hub/token', 'abc', { allowedHosts: ['192.168.1.10'] });
        expect(await bridge.vault.has('hub/token')).toBe(true);
        expect('get' in bridge.vault || 'read' in bridge.vault).toBe(false);
        await bridge.vault.delete('hub/token');
        expect(await bridge.vault.has('hub/token')).toBe(false);
    });

    it('echoes TCP data', async () => {
        const bridge = createMockBridge();
        const tcp = await bridge.net.tcp.open('127.0.0.1', 554);
        const received = new Promise<Uint8Array>((resolve) => tcp.onData(resolve));
        await tcp.send(new Uint8Array([1, 2, 3]));
        expect([...(await received)]).toEqual([1, 2, 3]);
    });

    it('keeps stored files isolated from caller mutation', async () => {
        const bridge = createMockBridge();
        const data = new Uint8Array([1]);
        await bridge.storage.write('a/b.json', data);
        data[0] = 9;
        expect([...((await bridge.storage.read('a/b.json')) ?? [])]).toEqual([1]);
        expect(await bridge.storage.list('a/')).toEqual(['a/b.json']);
    });

    it('delivers lifecycle events', () => {
        const bridge = createMockBridge();
        const seen: string[] = [];
        bridge.lifecycle.onBackground(() => seen.push('bg'));
        bridge.lifecycle.onForeground(() => seen.push('fg'));
        bridge.simulateLifecycle('background');
        bridge.simulateLifecycle('foreground');
        expect(seen).toEqual(['bg', 'fg']);
    });

    it('serves HTTP through the injected handler', async () => {
        const bridge = createMockBridge({
            http: async () => ({ status: 200, body: new Uint8Array([104, 105]) }),
        });
        const res = await bridge.net.http.request({ method: 'GET', url: 'http://hub.local/' });
        const chunks: number[] = [];
        for await (const chunk of res.body) chunks.push(...chunk);
        expect(res.status).toBe(200);
        expect(chunks).toEqual([104, 105]);
    });
});

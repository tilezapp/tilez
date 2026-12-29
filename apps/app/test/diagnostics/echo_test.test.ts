import { createMockBridge, type Bridge } from '@tilez/bridge';
import { describe, expect, it } from 'vitest';
import { runEchoTest } from '../../src/diagnostics/echo_test.ts';

describe('runEchoTest', () => {
    it('passes against an echoing peer', async () => {
        const result = await runEchoTest(createMockBridge(), { host: 'h', port: 7, bytes: 200_000 });
        expect(result).toMatchObject({ ok: true, bytes: 200_000, received: 200_000 });
        expect(result.error).toBeUndefined();
    });

    it('reports corrupted data', async () => {
        const mock = createMockBridge();
        const corrupting: Bridge = {
            ...mock,
            net: {
                ...mock.net,
                tcp: {
                    async open(host, port) {
                        const channel = await mock.net.tcp.open(host, port);

                        return {
                            ...channel,
                            onData: (listener) =>
                                channel.onData((data) => {
                                    const copy = data.slice();
                                    copy[10] = copy[10]! ^ 0xff;
                                    listener(copy);
                                }),
                        };
                    },
                },
            },
        };
        const result = await runEchoTest(corrupting, { host: 'h', port: 7, bytes: 1000 });
        expect(result.ok).toBe(false);
        expect(result.error).toBe('byte 10 differs');
    });

    it('reports a failed open', async () => {
        const mock = createMockBridge();
        const refusing: Bridge = {
            ...mock,
            net: { ...mock.net, tcp: { open: async () => Promise.reject(new Error('refused')) } },
        };
        const result = await runEchoTest(refusing, { host: 'h', port: 7, bytes: 10 });
        expect(result).toMatchObject({ ok: false, error: 'open failed: refused' });
    });
});

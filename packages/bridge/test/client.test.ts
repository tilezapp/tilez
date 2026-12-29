import { describe, expect, it } from 'vitest';
import { TCP_WRITE_CHUNK_BYTES, createBridgeClient, type FrameTransport } from '../src/client.ts';
import { FrameType, decodeFrame, encodeFrame, type Frame } from '../src/protocol.ts';

// Runtime globals that are outside the ES2023 lib this package is checked against.
declare const TextEncoder: new () => { encode(text: string) : Uint8Array };
declare const TextDecoder: new () => { decode(bytes: Uint8Array) : string };
declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const queueMicrotask: (callback: () => void) => void;

const utf8 = (text: string) => new TextEncoder().encode(text);

/** A shell stand-in: answers frames the way the native shells do, with a TCP echo peer. */
function fakeShell(options: { refuseOpen?: string; greeting?: Uint8Array; answerRequests?: boolean } = {}) {
    let toApp: (frame: Uint8Array) => void = () => {};
    const received: Frame[] = [];
    const reply = (type: FrameType, channelId: number, payload: Uint8Array = new Uint8Array()) =>
        queueMicrotask(() => toApp(encodeFrame({ type, channelId, payload })));

    const transport: FrameTransport = {
        post(bytes) {
            const frame = decodeFrame(bytes);
            received.push(frame);
            const id = frame.channelId;
            if (frame.type === FrameType.Open) {
                if (options.refuseOpen) {
                    reply(FrameType.Error, id, utf8(JSON.stringify({ message: options.refuseOpen })));
                } else {
                    reply(FrameType.Response, id);
                    if (options.greeting) {
                        reply(FrameType.Data, id, options.greeting);
                    }
                }
            } else if (frame.type === FrameType.Data) {
                reply(FrameType.Event, id, utf8('{"type":"written"}'));
                reply(FrameType.Data, id, frame.payload.slice());
            } else if (frame.type === FrameType.Close) {
                reply(FrameType.Close, id);
            } else if (frame.type === FrameType.Request && options.answerRequests) {
                reply(FrameType.Response, id, utf8('{}'));
            }
        },
        onFrame(listener) {
            toApp = listener;

            return () => {};
        },
    };

    return {
        transport,
        received,
        /** Push a raw frame to the app, as the shell would. */
        push: (type: FrameType, channelId: number, payload: Uint8Array = new Uint8Array()) =>
            toApp(encodeFrame({ type, channelId, payload })),
        pushRaw: (bytes: Uint8Array) => toApp(bytes),
    };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('bridge client: net.tcp', () => {
    it('sends an open request and echoes data larger than one chunk', async () => {
        const shell = fakeShell();
        const bridge = createBridgeClient(shell.transport);
        const tcp = await bridge.net.tcp.open('192.168.1.20', 554);

        const open = shell.received[0]!;
        expect(open.type).toBe(FrameType.Open);
        expect(JSON.parse(new TextDecoder().decode(open.payload))).toEqual({
            kind: 'tcp',
            host: '192.168.1.20',
            port: 554,
        });

        const sent = new Uint8Array(TCP_WRITE_CHUNK_BYTES * 2 + 100).map((_, i) => (i * 7) % 256);
        const echoed: number[] = [];
        tcp.onData((chunk) => echoed.push(...chunk));
        await tcp.send(sent);
        await tick();

        expect(shell.received.filter((frame) => frame.type === FrameType.Data).map((frame) => frame.payload.length)).toEqual([
            TCP_WRITE_CHUNK_BYTES,
            TCP_WRITE_CHUNK_BYTES,
            100,
        ]);
        expect(echoed).toEqual([...sent]);
    });

    it('rejects the open with the shell error message', async () => {
        const bridge = createBridgeClient(fakeShell({ refuseOpen: 'connection refused' }).transport);
        await expect(bridge.net.tcp.open('10.0.0.1', 1)).rejects.toThrow('connection refused');
    });

    it('keeps data that arrives before a listener is attached', async () => {
        const bridge = createBridgeClient(fakeShell({ greeting: new Uint8Array([1, 2, 3]) }).transport);
        const tcp = await bridge.net.tcp.open('host', 23);
        await tick(); // the greeting has arrived, nobody is listening yet
        const received = await new Promise<Uint8Array>((resolve) => tcp.onData(resolve));
        expect([...received]).toEqual([1, 2, 3]);
    });

    it('reports a remote close with its reason and fails later sends', async () => {
        const shell = fakeShell();
        const bridge = createBridgeClient(shell.transport);
        const tcp = await bridge.net.tcp.open('host', 23);
        const reasons: (string | undefined)[] = [];
        tcp.onClose((reason) => reasons.push(reason));

        shell.push(FrameType.Close, shell.received[0]!.channelId, utf8('connection reset'));
        expect(reasons).toEqual(['connection reset']);
        await expect(tcp.send(new Uint8Array([1]))).rejects.toThrow('channel closed');
        await expect(tcp.close()).resolves.toBeUndefined();
    });

    it('fails a send that was waiting when the channel closed', async () => {
        let toApp: (frame: Uint8Array) => void = () => {};
        const silent: FrameTransport = {
            post(bytes) {
                const frame = decodeFrame(bytes);
                // Opens succeed; writes are never acknowledged.
                if (frame.type === FrameType.Open) {
                    queueMicrotask(() =>
                        toApp(encodeFrame({ type: FrameType.Response, channelId: frame.channelId, payload: new Uint8Array() })),
                    );
                }
            },
            onFrame(listener) {
                toApp = listener;

                return () => {};
            },
        };
        const tcp = await createBridgeClient(silent).net.tcp.open('host', 23);
        const sending = tcp.send(new Uint8Array([1]));
        await tick();
        toApp(encodeFrame({ type: FrameType.Close, channelId: 1, payload: utf8('reset') }));
        await expect(sending).rejects.toThrow('channel closed: reset');
    });

    it('resolves close() once the shell confirms', async () => {
        const shell = fakeShell();
        const tcp = await createBridgeClient(shell.transport).net.tcp.open('host', 23);
        const reasons: (string | undefined)[] = [];
        tcp.onClose((reason) => reasons.push(reason));
        await tcp.close();
        expect(reasons).toEqual([undefined]);
        expect(shell.received.at(-1)!.type).toBe(FrameType.Close);
    });

    it('logs and survives malformed frames', async () => {
        const shell = fakeShell();
        const messages: string[] = [];
        const bridge = createBridgeClient(shell.transport, { log: (message) => messages.push(message) });
        shell.pushRaw(new Uint8Array([1, 2]));
        expect(messages).toHaveLength(1);
        await expect(bridge.net.tcp.open('host', 23)).resolves.toBeDefined();
    });

    it('fails an open that the shell never answers', async () => {
        const mute: FrameTransport = { post() {}, onFrame: () => () => {} };
        const bridge = createBridgeClient(mute, { openTimeoutMs: 5 });
        await expect(bridge.net.tcp.open('host', 23)).rejects.toThrow('did not answer');
    });

    it('fails operations that are not implemented yet', async () => {
        const bridge = createBridgeClient(fakeShell().transport);
        await expect(bridge.vault.has('x')).rejects.toThrow('not implemented');
        await expect(bridge.device.fullscreen(true)).rejects.toThrow('not implemented');
    });

    it('asks the shell to set the brightness, or to give it back', async () => {
        const shell = fakeShell({ answerRequests: true });
        const bridge = createBridgeClient(shell.transport);
        await bridge.device.setBrightness(0.1);
        await bridge.device.setBrightness(null);

        const requests = shell.received.filter((frame) => frame.type === FrameType.Request).map((frame) => JSON.parse(new TextDecoder().decode(frame.payload)) as unknown);
        expect(requests).toEqual([{ op: 'device.setBrightness', level: 0.1 }, { op: 'device.setBrightness', level: null }]);
    });

    it('starts a sensor for its first listener, passes its readings on, and stops it after the last', async () => {
        const shell = fakeShell({ answerRequests: true });
        const bridge = createBridgeClient(shell.transport);
        const seen: unknown[] = [];
        const stopFirst = await bridge.device.watchSensor('light', (reading) => seen.push(reading));
        const stopSecond = await bridge.device.watchSensor('light', () => {});

        shell.push(FrameType.Event, 0, utf8('{"type":"sensor","sensor":"light","lux":120}'));
        shell.push(FrameType.Event, 0, utf8('{"type":"sensor","sensor":"proximity","near":true}'));
        stopFirst();
        shell.push(FrameType.Event, 0, utf8('{"type":"sensor","sensor":"light","lux":40}'));
        stopSecond();
        await tick();

        expect(seen).toEqual([{ sensor: 'light', lux: 120 }]);
        const requests = shell.received.filter((frame) => frame.type === FrameType.Request).map((frame) => JSON.parse(new TextDecoder().decode(frame.payload)) as unknown);
        expect(requests).toEqual([{ op: 'device.watchSensor', sensor: 'light', enabled: true }, { op: 'device.watchSensor', sensor: 'light', enabled: false }]);
    });

    it('delivers lifecycle events from channel 0', () => {
        const shell = fakeShell();
        const bridge = createBridgeClient(shell.transport);
        const seen: string[] = [];
        bridge.lifecycle.onBackground(() => seen.push('background'));
        const stop = bridge.lifecycle.onForeground(() => seen.push('foreground'));

        shell.push(FrameType.Event, 0, utf8('{"type":"lifecycle","state":"background"}'));
        shell.push(FrameType.Event, 0, utf8('{"type":"lifecycle","state":"foreground"}'));
        stop();
        shell.push(FrameType.Event, 0, utf8('{"type":"lifecycle","state":"foreground"}'));
        expect(seen).toEqual(['background', 'foreground']);
    });

    it('fails what is open or waiting when the transport loses its host', async () => {
        const shell = fakeShell();
        let reset: (reason: string) => void = () => {};
        const bridge = createBridgeClient({
            ...shell.transport,
            onReset(listener) {
                reset = listener;

                return () => {};
            },
        });
        const channel = await bridge.net.tcp.open('host', 23);
        const closed = new Promise<string | undefined>((resolve) => channel.onClose(resolve));
        // A request the host will never answer: the fake shell ignores requests.
        const waiting = bridge.storage.read('dashboard.json');

        reset('socket closed');
        await expect(waiting).rejects.toThrow('connection to the host lost (socket closed)');
        await expect(closed).resolves.toBe('connection to the host lost (socket closed)');
        await expect(channel.send(utf8('x'))).rejects.toThrow('channel closed');
        // The next connection serves new operations.
        await expect(bridge.net.tcp.open('host', 23)).resolves.toBeDefined();
    });

    it('refuses storage paths that leave the storage root, before asking the shell', async () => {
        const shell = fakeShell();
        const bridge = createBridgeClient(shell.transport);
        for (const path of ['../x', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', '', '.']) {
            await expect(bridge.storage.read(path)).rejects.toThrow('invalid storage path');
        }
        expect(shell.received).toHaveLength(0);
    });
});

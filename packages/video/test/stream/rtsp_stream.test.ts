import type { TcpChannel } from '@tilez/bridge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoCodec } from '../../src/codec/video_codec.ts';
import type { PipelineStats } from '../../src/webcodecs/webcodecs_pipeline.ts';
import { RtspStream, type RtspStreamOptions } from '../../src/stream/rtsp_stream.ts';
import { RTP, ok, playingCamera, type Request } from '../support/fake_camera.ts';
import type { VideoPipeline } from '../../src/stream/video_pipeline.ts';

/**
 * Stands in for depacketiser and decoder: the test says how many pictures were decoded, and which
 * codecs the engine plays.
 */
function fakePipeline(codecs: readonly VideoCodec[] = ['h264', 'h265']) {
    let frames = 0;
    const calls: string[] = [];
    const pushed: Uint8Array[][] = [];
    const pipeline: VideoPipeline = {
        mode: 'worker',
        fallbackReason: null,
        start(track) {
            frames = 0;
            calls.push(`start ${track.codec} ${track.payloadType}`);
        },
        push(packets) {
            pushed.push(packets);
        },
        pushUnits: () => {},
        end: () => void calls.push('end'),
        stats: () => ({ depacketizer: {}, decoder: { framesDecoded: frames, firstFrameTime: null } }) as PipelineStats,
        close: () => void calls.push('close'),
        playableCodecs: async () => codecs,
    };

    return { pipeline, calls, pushed, decode: (count: number) => (frames += count) };
}

function setup(options: Partial<RtspStreamOptions> = {}) {
    const fake = fakePipeline();
    const cameras: ReturnType<typeof playingCamera>[] = [];
    // Set by a test to make connection attempts fail.
    const network = { down: false };
    const openChannel = vi.fn(async () : Promise<TcpChannel> => {
        if (network.down) {
            throw new Error('connect timed out');
        }

        const camera = playingCamera();
        cameras.push(camera);

        return camera.channel;
    });
    const stream = new RtspStream({
        url: 'rtsp://cam:7447/key',
        openChannel,
        canvas: {} as HTMLCanvasElement,
        createPipeline: async () => fake.pipeline,
        ...options,
    });
    const events = () : string[] => stream.stats().events.map((event) => event.type);

    return { stream, cameras, network, openChannel, events, ...fake };
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('RtspStream', () => {
    it('connects, starts the pipeline and hands on the packets of a task in one batch', async () => {
        const { stream, cameras, calls, pushed, openChannel } = setup();
        expect(stream.stats()).toMatchObject({ state: 'stopped', mode: null, session: null });
        await stream.start();

        expect(openChannel).toHaveBeenCalledExactlyOnceWith('cam', 7447);
        expect(calls).toEqual(['start h264 97']);
        expect(pushed).toEqual([[RTP]]); // the packet that came with the PLAY answer
        expect(stream.stats()).toMatchObject({
            state: 'playing',
            mode: 'worker',
            sessions: 1,
            stalls: 0,
            failures: 0,
            session: { rtpBytes: RTP.length, track: { codec: 'h264', payloadType: 97, clockRate: 90000 } },
        });

        const camera = cameras[0]!;
        const frame = Uint8Array.of(0x24, 2, 0, RTP.length, ...RTP);
        camera.push(Uint8Array.of(...frame, ...frame, ...frame));
        await vi.advanceTimersByTimeAsync(0);
        expect(pushed).toHaveLength(2);
        expect(pushed[1]).toHaveLength(3);
        expect(stream.stats().session?.rtpBytes).toBe(4 * RTP.length);
        await stream.stop();
    });

    it('reconnects at once when no picture is decoded for the stall timeout', async () => {
        const { stream, cameras, calls, decode, events } = setup();
        await stream.start();
        decode(10);
        await vi.advanceTimersByTimeAsync(29_000);
        expect(stream.stats()).toMatchObject({ state: 'playing', stalls: 0 });
        expect(cameras).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(2000);
        expect(cameras).toHaveLength(2);
        expect(cameras[0]!.requests.at(-1)?.method).toBe('TEARDOWN');
        expect(cameras[0]!.isClosed()).toBe(true);
        expect(calls).toEqual(['start h264 97', 'end', 'start h264 97']);
        expect(events()).toEqual(['connecting', 'playing', 'first-picture', 'stalled', 'connecting', 'playing']);
        expect(stream.stats()).toMatchObject({
            state: 'playing',
            sessions: 2,
            stalls: 1,
            failures: 0,
            lastError: 'no picture for 30 s',
            framesDecodedTotal: 10,
        });
        await stream.stop();
    });

    it('does not stall while pictures keep coming, however slowly', async () => {
        const { stream, cameras, decode } = setup();
        await stream.start();
        for (let i = 0; i < 12; i++) {
            decode(1);
            await vi.advanceTimersByTimeAsync(25_000);
        }
        expect(cameras).toHaveLength(1);
        expect(stream.stats()).toMatchObject({ state: 'playing', stalls: 0, framesDecodedTotal: 12 });
        await stream.stop();
    });

    it('stalls a session that never shows a picture', async () => {
        const { stream, events } = setup({ stallTimeoutMs: 5000 });
        await stream.start();
        await vi.advanceTimersByTimeAsync(5500);
        expect(events()).toEqual(['connecting', 'playing', 'stalled', 'connecting', 'playing']);
        await stream.stop();
    });

    it('waits before reconnecting when the camera closes the connection', async () => {
        const { stream, cameras, decode, events } = setup();
        await stream.start();
        decode(5);
        await vi.advanceTimersByTimeAsync(1000);
        cameras[0]!.drop('ECONNRESET');
        expect(stream.stats()).toMatchObject({ state: 'waiting', failures: 1, lastError: 'ECONNRESET' });

        await vi.advanceTimersByTimeAsync(1900);
        expect(cameras).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(200);
        expect(cameras).toHaveLength(2);
        expect(events()).toEqual(['connecting', 'playing', 'first-picture', 'closed', 'connecting', 'playing']);
        expect(stream.stats()).toMatchObject({ state: 'playing', sessions: 2 });
        await stream.stop();
    });

    it('retries a camera that cannot be reached with growing waits', async () => {
        const { stream, network, openChannel, cameras } = setup();
        network.down = true;
        await stream.start(); // resolves although the first attempt failed
        expect(stream.stats()).toMatchObject({ state: 'waiting', sessions: 0, failures: 1, lastError: 'connect timed out' });

        // Attempts after 2, 4, 8 and then every 15 seconds.
        const attemptsAt = async (ms: number) : Promise<number> => {
            await vi.advanceTimersByTimeAsync(ms);

            return openChannel.mock.calls.length;
        };
        expect(await attemptsAt(1900)).toBe(1);
        expect(await attemptsAt(200)).toBe(2);
        expect(await attemptsAt(4000)).toBe(3);
        expect(await attemptsAt(8000)).toBe(4);
        expect(await attemptsAt(14_000)).toBe(4);
        expect(await attemptsAt(1000)).toBe(5);
        expect(await attemptsAt(15_000)).toBe(6);

        network.down = false;
        await vi.advanceTimersByTimeAsync(15_000);
        expect(cameras).toHaveLength(1);
        expect(stream.stats()).toMatchObject({ state: 'playing', sessions: 1, failures: 6 });
        await stream.stop();
    });

    it('starts again with a short wait once a picture was decoded', async () => {
        const { stream, network, cameras, decode, openChannel } = setup();
        network.down = true;
        await stream.start();
        await vi.advanceTimersByTimeAsync(6100); // attempts 2 and 3 failed
        network.down = false;
        await vi.advanceTimersByTimeAsync(8000);
        expect(stream.stats().state).toBe('playing');
        decode(1);
        await vi.advanceTimersByTimeAsync(1000);

        cameras[0]!.drop();
        const before = openChannel.mock.calls.length;
        await vi.advanceTimersByTimeAsync(2100);
        expect(openChannel.mock.calls.length).toBe(before + 1);
        await stream.stop();
    });

    it('reports a refused stream and keeps trying', async () => {
        const fake = fakePipeline();
        const camera = () =>
            playingCamera({ DESCRIBE: (request) => `RTSP/1.0 404 Not Found\r\nCSeq: ${request.headers.CSeq}\r\n\r\n` });
        const cameras: ReturnType<typeof camera>[] = [];
        const stream = new RtspStream({
            url: 'rtsp://cam/nothing',
            openChannel: async () => {
                cameras.push(camera());

                return cameras.at(-1)!.channel;
            },
            canvas: {} as HTMLCanvasElement,
            createPipeline: async () => fake.pipeline,
        });
        await stream.start();
        expect(stream.stats()).toMatchObject({ state: 'waiting', lastError: 'DESCRIBE failed: 404 Not Found' });
        expect(cameras[0]!.isClosed()).toBe(true);
        await vi.advanceTimersByTimeAsync(2100);
        expect(cameras).toHaveLength(2);
        await stream.stop();
    });

    describe('with an H.265 camera', () => {
        const h265Sdp = 'v=0\r\na=control:*\r\nm=video 0 RTP/AVP 97\r\na=control:trackID=2\r\na=rtpmap:97 H265/90000\r\n';
        const h265Camera = () : ReturnType<typeof playingCamera> =>
            playingCamera({ DESCRIBE: (request: Request) => ok(request, 'Content-Base: rtsp://cam:7447/key/\r\nContent-Type: application/sdp\r\n', h265Sdp) });

        function setupH265(codecs: readonly VideoCodec[]) {
            const fake = fakePipeline(codecs);
            const cameras: ReturnType<typeof playingCamera>[] = [];
            const told: string[] = [];
            const stream = new RtspStream({
                url: 'rtsp://cam:7447/key',
                openChannel: async () => {
                    cameras.push(h265Camera());

                    return cameras.at(-1)!.channel;
                },
                canvas: {} as HTMLCanvasElement,
                createPipeline: async () => fake.pipeline,
                onEvent: (event) => told.push(`${event.type}${event.detail ? `: ${event.detail}` : ''}`),
            });

            return { stream, cameras, told, ...fake };
        }

        it('plays it where the engine decodes H.265', async () => {
            const { stream, cameras, calls } = setupH265(['h264', 'h265']);
            await stream.start();
            expect(calls).toEqual(['start h265 97']);
            expect(cameras[0]!.requests.map((request) => request.method)).toEqual(['OPTIONS', 'DESCRIBE', 'SETUP', 'PLAY']);
            expect(stream.stats()).toMatchObject({ state: 'playing', session: { track: { codec: 'h265', packetizationMode: 0, profileLevelId: null } } });
            await stream.stop();
        });

        it('says the device cannot play it where the engine does not, before setting it up', async () => {
            const { stream, cameras, calls, told } = setupH265(['h264']);
            await stream.start();
            expect(calls).toEqual([]);
            expect(cameras[0]!.requests.map((request) => request.method)).toEqual(['OPTIONS', 'DESCRIBE']);
            expect(told).toEqual(['connecting', 'error: this device cannot play H.265 video']);
            expect(stream.stats()).toMatchObject({ state: 'waiting', lastError: 'this device cannot play H.265 video' });
            await stream.stop();
        });
    });

    it('tells each event as it happens, why it does not play included', async () => {
        const told: string[] = [];
        const { stream, network, decode } = setup({ onEvent: (event) => told.push(`${event.type}${event.detail ? `: ${event.detail}` : ''}`) });
        network.down = true;
        await stream.start();
        expect(told).toEqual(['connecting', 'error: connect timed out']);

        network.down = false;
        await vi.advanceTimersByTimeAsync(2100);
        decode(1);
        await vi.advanceTimersByTimeAsync(600);
        expect(told.slice(2)).toEqual(['connecting', 'playing', 'first-picture']);
        await stream.stop();
    });

    it('stops for good', async () => {
        const { stream, cameras, calls, openChannel, decode } = setup();
        await stream.start();
        decode(7);
        await stream.stop();
        expect(cameras[0]!.requests.at(-1)?.method).toBe('TEARDOWN');
        expect(calls).toEqual(['start h264 97', 'end', 'close']);
        expect(stream.stats()).toMatchObject({ state: 'stopped', framesDecodedTotal: 7 });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(openChannel).toHaveBeenCalledOnce();
        expect(stream.stats().events.at(-1)?.type).toBe('stopped');
    });

    it('can be stopped while it waits to retry', async () => {
        const { stream, network, openChannel } = setup();
        network.down = true;
        await stream.start();
        await stream.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(openChannel).toHaveBeenCalledOnce();
    });
});

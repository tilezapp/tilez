import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessUnit } from '../../src/codec/video_codec.ts';
import type { PipelineStats } from '../../src/webcodecs/webcodecs_pipeline.ts';
import { HlsStream } from '../../src/stream/hls_stream.ts';
import type { VideoPipeline } from '../../src/stream/video_pipeline.ts';
import { fragment, initSection, picture } from '../support/fmp4_builder.ts';

// The HLS stream (docs/specs/video-hls.md VH-3 to VH-6) against a stand-in for Home Assistant's
// low-latency HLS: parts of three pictures a third of a second apart, one part more each time the
// player holds a reload for it.

const BASE = 'http://10.0.0.22:8123/api/hls/made-up/';
const encoder = new TextEncoder();

function server() {
    const requests: string[] = [];
    // The parts of segment 1 there are so far: 1.0 to 1.<last>.
    let last = 3;
    const playlist = () : string => [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS', '#EXT-X-MAP:URI="init.mp4"', '#EXT-X-TARGETDURATION:8', '#EXT-X-MEDIA-SEQUENCE:1',
        '#EXT-X-PART-INF:PART-TARGET=1.000', '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=2.000',
        ...Array.from({ length: last + 1 }, (_, part) => `#EXT-X-PART:DURATION=1.000,URI="./segment/1.${part}.m4s"${part % 3 === 0 ? ',INDEPENDENT=YES' : ''}`),
        `#EXT-X-PRELOAD-HINT:TYPE=PART,URI="./segment/1.${last + 1}.m4s"`,
    ].join('\n');
    const fetch = async (url: string) : Promise<{ status: number; body: Uint8Array }> => {
        const path = url.slice(BASE.length);
        requests.push(path);
        if (path === 'master_playlist.m3u8') {
            return { status: 200, body: encoder.encode('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4d401f,mp4a.40.2"\nplaylist.m3u8\n') };
        }
        if (path.startsWith('playlist.m3u8')) {
            const held = /_HLS_part=(\d+)/.exec(path);
            if (held && Number(held[1]) > last) {
                // Held until the part is made: a second, as the camera's parts.
                await new Promise((resolve) => setTimeout(resolve, 1_000));
                last = Number(held[1]);
            }
            return { status: 200, body: encoder.encode(playlist()) };
        }
        if (path === 'init.mp4') {
            return { status: 200, body: initSection() };
        }
        const part = /segment\/1\.(\d+)\.m4s/.exec(path);
        if (part) {
            const index = Number(part[1]);
            const samples = [0, 1, 2].map((each) => ({ duration: 30_000, key: index % 3 === 0 && each === 0, nalus: picture(index % 3 === 0 && each === 0, index * 3 + each) }));
            return { status: 200, body: fragment(index + 1, 90_000 * index, samples) };
        }

        return { status: 404, body: new Uint8Array() };
    };

    return { fetch, requests };
}

function fakePipeline() {
    let frames = 0;
    const pushed: { at: number; units: AccessUnit[] }[] = [];
    const calls: string[] = [];
    const pipeline: VideoPipeline = {
        mode: 'worker',
        fallbackReason: null,
        start: (track) => void calls.push(`start ${track.clockRate}`),
        push: () => {},
        pushUnits(units) {
            if (units.length > 0) {
                pushed.push({ at: performance.now(), units });
                frames += units.length;
            }
        },
        end: () => void calls.push('end'),
        stats: () => ({ depacketizer: {}, decoder: { framesDecoded: frames, firstFrameTime: null } }) as PipelineStats,
        close: () => void calls.push('close'),
        playableCodecs: async () => ['h264'],
    };

    return { pipeline, pushed, calls };
}

describe('HlsStream (VH-3 to VH-6)', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }));
    afterEach(() => vi.useRealTimers());

    function setup() {
        const hls = server();
        const fake = fakePipeline();
        const stream = new HlsStream({ url: `${BASE}master_playlist.m3u8`, fetch: hls.fetch, canvas: {} as HTMLCanvasElement, createPipeline: async () => fake.pipeline });

        return { hls, fake, stream };
    }

    it('starts close to live at an independent part, and takes each part once, held for the next', async () => {
        const { hls, fake, stream } = setup();
        await stream.start();
        await vi.advanceTimersByTimeAsync(3_000);

        expect(fake.calls[0]).toBe('start 90000');
        // 2 s back from the end of 1.0 to 1.3 is 1.2; the independent part at or before it is 1.0.
        const pieces = hls.requests.filter((path) => path.startsWith('segment/'));
        expect(pieces.slice(0, 6)).toEqual(['segment/1.0.m4s', 'segment/1.1.m4s', 'segment/1.2.m4s', 'segment/1.3.m4s', 'segment/1.4.m4s', 'segment/1.5.m4s']);
        expect(new Set(pieces).size).toBe(pieces.length);
        expect(hls.requests).toContain('playlist.m3u8?_HLS_msn=1&_HLS_part=4');
        // The first picture is the key picture, with its parameter sets.
        expect(fake.pushed[0]!.units[0]).toMatchObject({ key: true, timestamp: 0 });
        expect(fake.pushed[0]!.units[0]!.parameterSets).toHaveLength(2);
        expect(stream.stats().state).toBe('playing');
        await stream.stop();
    });

    it('hands the pictures on at their own times, not all at once (VH-5)', async () => {
        const { fake, stream } = setup();
        await stream.start();
        await vi.advanceTimersByTimeAsync(2_000);

        const times = fake.pushed.flatMap((each) => each.units.map(() => each.at));
        const first = times[0]!;
        // Three pictures a third of a second apart in each part; about six in two seconds, not the
        // twelve that four parts at once would give.
        expect(times.slice(0, 4).map((time) => Math.round((time - first) / 10) * 10)).toEqual([0, 330, 670, 1000]);
        expect(times.length).toBeLessThanOrEqual(7);
        await stream.stop();
    });

    it('starts again after a failure, with back-off', async () => {
        const { hls, fake, stream } = setup();
        let down = true;
        const failing = new HlsStream({
            url: `${BASE}master_playlist.m3u8`,
            fetch: async (url, timeoutMs) => (down ? { status: 404, body: new Uint8Array() } : hls.fetch(url)),
            canvas: {} as HTMLCanvasElement,
            createPipeline: async () => fake.pipeline,
            retryDelayMs: 1_000,
        });
        await failing.start();
        expect(failing.stats()).toMatchObject({ state: 'waiting', failures: 1, lastError: 'master_playlist.m3u8 answered 404' });
        down = false;
        await vi.advanceTimersByTimeAsync(1_500);
        expect(failing.stats().state).toBe('playing');
        await failing.stop();
        await stream.stop();
    });
});

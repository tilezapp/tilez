import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wallNow } from '@tilez/util';
import type { AccessUnit } from '../../src/codec/video_codec.ts';
import { parseFragments, parseInit } from '../../src/hls/fmp4.ts';
import { MsePipeline, type MediaSourceKind } from '../../src/mse/mse_pipeline.ts';
import { RtspParser } from '../../src/rtsp/rtsp_parser.ts';
import { findVideoTrack, parseSdp } from '../../src/rtsp/sdp.ts';

// A session as camera C1 sends it through the MSE pipeline, with stand-ins for MediaSource,
// SourceBuffer and the video element: what is appended is read back, nothing is decoded.

const meta = JSON.parse(readFileSync(new URL('../fixtures/c1-h264.json', import.meta.url), 'utf8')) as {
    sdp: string;
    rtpChannel: number;
};
const stream = new Uint8Array(readFileSync(new URL('../fixtures/c1-h264.rtsp.bin', import.meta.url)));
const track = findVideoTrack(parseSdp(meta.sdp))!;

function packets() : Uint8Array[] {
    return new RtspParser()
        .push(stream)
        .flatMap((message) => (message.kind === 'interleaved' && message.channel === meta.rtpChannel ? [message.payload] : []));
}

class FakeSourceBuffer extends EventTarget {
    updating = false;
    ranges: [number, number][] = [];
    readonly appended: Uint8Array[] = [];

    get buffered() : TimeRanges {
        const ranges = this.ranges;

        return { length: ranges.length, start: (index: number) => ranges[index]![0], end: (index: number) => ranges[index]![1] };
    }

    appendBuffer(data: Uint8Array) : void {
        this.appended.push(data.slice());
        this.updating = true;
    }

    remove() : void {
        this.updating = true;
    }

    finish() : void {
        this.updating = false;
        this.dispatchEvent(new Event('updateend'));
    }
}

class FakeMediaSource extends EventTarget {
    static supported = true;
    static readonly instances: FakeMediaSource[] = [];
    readyState: ReadyState = 'closed';
    readonly types: string[] = [];
    readonly sourceBuffers: FakeSourceBuffer[] = [];

    static isTypeSupported() : boolean {
        return FakeMediaSource.supported;
    }

    constructor() {
        super();
        FakeMediaSource.instances.push(this);
    }

    addSourceBuffer(type: string) : FakeSourceBuffer {
        this.types.push(type);
        const sourceBuffer = new FakeSourceBuffer();
        this.sourceBuffers.push(sourceBuffer);

        return sourceBuffer;
    }

    endOfStream() : void {
        this.readyState = 'ended';
    }

    /** As when the video element has taken it on. */
    open() : void {
        this.readyState = 'open';
        this.dispatchEvent(new Event('sourceopen'));
    }
}

class FakeVideo extends EventTarget {
    muted = false;
    defaultMuted = false;
    playsInline = false;
    disableRemotePlayback = false;
    readonly style: Record<string, string> = {};
    src = '';
    currentTime = 0;
    playbackRate = 1;
    paused = true;
    readyState = 0;
    videoWidth = 0;
    videoHeight = 0;
    error: { code: number; message: string } | null = null;
    decodedFrames = 0;
    loads = 0;
    removed = false;
    readonly #callbacks = new Map<number, (now: number, metadata: { mediaTime: number }) => void>();
    #nextId = 1;

    setAttribute() : void {}

    removeAttribute(name: string) : void {
        if (name === 'src') {
            this.src = '';
        }
    }

    /** A new load: no error, and the counts start again. */
    load() : void {
        this.loads++;
        this.error = null;
        this.decodedFrames = 0;
    }

    remove() : void {
        this.removed = true;
    }

    async play() : Promise<void> {
        this.paused = false;
    }

    getVideoPlaybackQuality() : { totalVideoFrames: number; droppedVideoFrames: number } {
        return { totalVideoFrames: this.decodedFrames, droppedVideoFrames: 0 };
    }

    requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) : number {
        const id = this.#nextId++;
        this.#callbacks.set(id, callback);

        return id;
    }

    cancelVideoFrameCallback(id: number) : void {
        this.#callbacks.delete(id);
    }

    get waitingCallbacks() : number {
        return this.#callbacks.size;
    }

    /** The engine presents the picture at `mediaTime`. */
    present(mediaTime: number) : void {
        const callbacks = [...this.#callbacks.values()];
        this.#callbacks.clear();
        for (const callback of callbacks) {
            callback(0, { mediaTime });
        }
    }
}

function setup() {
    const video = new FakeVideo();
    const body = { append: vi.fn() };
    vi.stubGlobal('document', { createElement: () => video, body, documentElement: body });
    let urls = 0;
    const created: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
        const url = `blob:media-${++urls}`;
        created.push(url);

        return url;
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const drawImage = vi.fn();
    const canvas = { width: 300, height: 150, getContext: () => ({ drawImage }) };
    const kind: MediaSourceKind = { name: 'MediaSource', create: FakeMediaSource as unknown as MediaSourceKind['create'] };
    const logs: string[] = [];
    const pipeline = new MsePipeline(canvas as unknown as HTMLCanvasElement, (message) => logs.push(message), kind);

    return { pipeline, video, body, canvas, drawImage, created, revoke, logs, mediaSource: () => FakeMediaSource.instances.at(-1)! };
}

beforeEach(() => {
    FakeMediaSource.supported = true;
    FakeMediaSource.instances.length = 0;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('MsePipeline', () => {
    it('plays the recorded packets: an initialisation segment, then the pictures, painted as they are shown', () => {
        const { pipeline, video, body, canvas, drawImage, created, revoke, mediaSource } = setup();
        expect(pipeline.stats()).toBeNull();
        pipeline.start(track);
        expect(body.append).toHaveBeenCalledWith(video);
        expect(video).toMatchObject({ muted: true, playsInline: true, disableRemotePlayback: true, src: 'blob:media-1' });

        pipeline.push(packets(), wallNow() - 20);
        // Muxed and waiting for the MediaSource to open.
        expect(pipeline.stats()!.decoder).toMatchObject({
            config: { codec: 'avc1.4d401f', codedWidth: 1024, codedHeight: 576, hardwareAcceleration: 'no-preference' },
            decodeQueueSize: 79,
            framesDecoded: 0,
        });
        expect(pipeline.stats()!.depacketizer).toMatchObject({ packets: 87, accessUnits: 79, keyFrames: 3 });

        mediaSource().open();
        expect(revoke).toHaveBeenCalledWith(created[0]);
        expect(mediaSource().types).toEqual(['video/mp4; codecs="avc1.4d401f"']);
        const sourceBuffer = mediaSource().sourceBuffers[0]!;
        expect(sourceBuffer.appended).toHaveLength(1); // one at a time
        const init = parseInit(sourceBuffer.appended[0]!)!;
        expect([init.sps, init.pps]).toEqual(track.parameterSets);

        sourceBuffer.ranges = [[0, 0.1]];
        sourceBuffer.finish();
        expect(sourceBuffer.appended).toHaveLength(2);
        const samples = parseFragments(sourceBuffer.appended[1]!, init);
        expect(samples).toHaveLength(79);
        expect(samples.filter((sample) => sample.key)).toHaveLength(3);
        expect(video.paused).toBe(false); // started once there was data
        sourceBuffer.finish();
        expect(pipeline.stats()!.decoder.decodeQueueSize).toBe(0);

        // The first picture is shown: the canvas takes its size, and its arrival time gives the latency.
        video.videoWidth = 1024;
        video.videoHeight = 576;
        video.decodedFrames = 1;
        video.present(0);
        expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 1024, 576);
        expect(canvas).toMatchObject({ width: 1024, height: 576 });
        const stats = pipeline.stats()!.decoder;
        expect(stats).toMatchObject({ framesDecoded: 1, fps: 1, displayWidth: 1024, displayHeight: 576, decoderErrors: 0 });
        expect(stats.firstFrameTime).not.toBeNull();
        expect(stats.latencyMs).toBeGreaterThanOrEqual(20);
        expect(stats.latencyMs).toBeLessThan(1000);
        expect(video.waitingCallbacks).toBe(1); // asks for the next picture

        // Ended: the MediaSource is let go, painting stops, the canvas keeps its picture and the numbers stay.
        pipeline.end();
        expect(revoke).toHaveBeenCalledTimes(2);
        expect(video.src).toBe('');
        expect(video.loads).toBe(1);
        expect(mediaSource().readyState).toBe('ended');
        expect(video.waitingCallbacks).toBe(0);
        expect(canvas.width).toBe(1024);
        expect(pipeline.stats()!.decoder.framesDecoded).toBe(1);
        pipeline.push(packets(), 0); // no session
        expect(FakeMediaSource.instances).toHaveLength(1);

        pipeline.close();
        expect(video.removed).toBe(true);
    });

    it('starts at a key picture', () => {
        const { pipeline, mediaSource } = setup();
        pipeline.start({ codec: 'h264', payloadType: 0, clockRate: 90_000 });
        mediaSource().open();
        const delta: AccessUnit = { timestamp: 0, key: false, nalus: [new Uint8Array([0x41, 1])] };
        pipeline.pushUnits([delta]);
        expect(mediaSource().sourceBuffers).toHaveLength(0);
        expect(pipeline.stats()!.decoder.droppedAccessUnits).toBe(1);

        pipeline.pushUnits([{ timestamp: 3000, key: true, nalus: [new Uint8Array([0x65, 2])], parameterSets: track.parameterSets }, { ...delta, timestamp: 6000 }]);
        const sourceBuffer = mediaSource().sourceBuffers[0]!;
        sourceBuffer.finish();
        expect(parseFragments(sourceBuffer.appended[1]!, parseInit(sourceBuffer.appended[0]!)!).map((sample) => sample.key)).toEqual([true, false]);
    });

    it('says so when the engine cannot play the stream', () => {
        const { pipeline, mediaSource, logs } = setup();
        FakeMediaSource.supported = false;
        pipeline.start(track);
        pipeline.push(packets(), 0);
        mediaSource().open();
        expect(mediaSource().sourceBuffers).toHaveLength(0);
        expect(pipeline.stats()!.decoder).toMatchObject({ decoderErrors: 1, lastError: 'the engine cannot play video/mp4; codecs="avc1.4d401f"' });
        expect(logs).toContain('video: the engine cannot play video/mp4; codecs="avc1.4d401f"');
    });

    it('opens a fresh MediaSource when the video element fails, from the next key picture', () => {
        const { pipeline, video, mediaSource } = setup();
        pipeline.start(track);
        pipeline.push(packets(), 0);
        const first = mediaSource();
        first.open();
        video.decodedFrames = 40;

        video.error = { code: 3, message: 'decode error' };
        video.dispatchEvent(new Event('error'));
        expect(FakeMediaSource.instances).toHaveLength(2);
        expect(video.src).toBe('blob:media-2');
        expect(pipeline.stats()!.decoder).toMatchObject({ decoderErrors: 1, lastError: 'the media element failed (3: decode error)', framesDecoded: 40 });

        // A picture that is not a key picture waits; the next key picture comes with an initialisation segment.
        mediaSource().open();
        pipeline.pushUnits([{ timestamp: 0, key: false, nalus: [new Uint8Array([0x41, 1])] }]);
        expect(mediaSource().sourceBuffers).toHaveLength(0);
        pipeline.pushUnits([{ timestamp: 3600, key: true, nalus: [new Uint8Array([0x65, 2])], parameterSets: track.parameterSets }]);
        expect(parseInit(mediaSource().sourceBuffers[0]!.appended[0]!)).toBeDefined();
    });

    it('starts every session with a fresh MediaSource and fresh numbers', () => {
        const { pipeline, mediaSource } = setup();
        pipeline.start(track);
        pipeline.push(packets(), 0);
        expect(pipeline.stats()!.depacketizer.accessUnits).toBe(79);
        const first = mediaSource();

        pipeline.start(track);
        expect(first.readyState).toBe('closed'); // never opened: nothing to end
        expect(FakeMediaSource.instances).toHaveLength(2);
        expect(pipeline.stats()!.depacketizer.accessUnits).toBe(0);
        expect(pipeline.stats()!.decoder.config).toBeNull();
    });
});

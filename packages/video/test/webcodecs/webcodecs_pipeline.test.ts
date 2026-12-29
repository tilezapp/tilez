import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wallNow } from '@tilez/util';
import { WebCodecsPipeline } from '../../src/webcodecs/webcodecs_pipeline.ts';
import { RtspParser } from '../../src/rtsp/rtsp_parser.ts';
import { findVideoTrack, parseSdp } from '../../src/rtsp/sdp.ts';

// A session as camera C1 sends it (see rtsp/depacketizer.test.ts) through the whole pipeline,
// with a stand-in for the WebCodecs decoder that "decodes" every chunk at once.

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

class InstantDecoder {
    state = 'unconfigured';
    decodeQueueSize = 0;
    readonly #init: { output(frame: unknown) : void };

    constructor(init: { output(frame: unknown) : void }) {
        this.#init = init;
    }
    configure() : void {
        this.state = 'configured';
    }
    decode(chunk: { timestamp: number }) : void {
        this.#init.output({ timestamp: chunk.timestamp, displayWidth: 1024, displayHeight: 576, format: 'NV12', close() {} });
    }
    close() : void {
        this.state = 'closed';
    }
}

beforeEach(() => {
    vi.stubGlobal('VideoDecoder', InstantDecoder);
    vi.stubGlobal(
        'EncodedVideoChunk',
        class {
            constructor(init: object) {
                Object.assign(this, init);
            }
        },
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('WebCodecsPipeline', () => {
    it('turns the recorded packets into pictures', () => {
        const frames: { timestamp: number }[] = [];
        const pipeline = new WebCodecsPipeline((frame) => frames.push(frame));
        expect(pipeline.stats()).toBeNull();
        pipeline.push(packets(), 0); // before a session: ignored
        pipeline.start(track);
        pipeline.push(packets(), wallNow() - 20);

        // 79 complete pictures; the last one is still waiting for the end of its access unit.
        expect(frames).toHaveLength(79);
        expect(frames[1]!.timestamp - frames[0]!.timestamp).toBe(360_000); // 32 400 ticks of 90 kHz
        const stats = pipeline.stats()!;
        expect(stats.depacketizer).toMatchObject({ packets: 87, accessUnits: 79, keyFrames: 3 });
        expect(stats.decoder).toMatchObject({ framesDecoded: 79, acceleration: 'hardware', droppedAccessUnits: 0 });
        expect(stats.decoder.config).toMatchObject({ codec: 'avc1.4d401f', codedWidth: 1024, codedHeight: 576 });
        // Arrival time travels with the picture.
        expect(stats.decoder.latencyMaxMs).toBeGreaterThanOrEqual(20);
        expect(stats.decoder.latencyMaxMs).toBeLessThan(1000);
    });

    it('ignores packets of another payload type', () => {
        const frames: unknown[] = [];
        const pipeline = new WebCodecsPipeline((frame) => frames.push(frame));
        pipeline.start({ ...track, payloadType: 96 });
        pipeline.push(packets(), 0);
        expect(frames).toHaveLength(0);
        expect(pipeline.stats()!.depacketizer.packets).toBe(0);
    });

    it('starts every session from scratch and keeps the numbers of the ended one', () => {
        const frames: unknown[] = [];
        const pipeline = new WebCodecsPipeline((frame) => frames.push(frame));
        pipeline.start(track);
        pipeline.push(packets(), 0);
        pipeline.end();
        expect(pipeline.stats()!.decoder.framesDecoded).toBe(79);
        pipeline.push(packets(), 0); // no session
        expect(frames).toHaveLength(79);

        pipeline.start(track);
        expect(pipeline.stats()!.decoder.framesDecoded).toBe(0);
        pipeline.push(packets(), 0);
        expect(pipeline.stats()!.decoder.framesDecoded).toBe(79);
    });
});

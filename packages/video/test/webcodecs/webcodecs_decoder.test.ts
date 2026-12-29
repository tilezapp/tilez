import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import type { AccessUnit } from '../../src/codec/video_codec.ts';
import { WebCodecsDecoder, canvasSink } from '../../src/webcodecs/webcodecs_decoder.ts';

const SPS = base64ToBytes('Z01AH5pkAgAk/4C3AQEBQAAA+gAAMNQnaCIRqA=='); // Main 3.1, 1024x576
const PPS = Uint8Array.of(0x68, 0xee, 0x3c, 0x80);

interface Init {
    output(frame: unknown) : void;
    error(error: Error) : void;
}

/** Stands in for the WebCodecs decoder: records what it is given, decodes nothing by itself. */
class FakeVideoDecoder {
    static instances: FakeVideoDecoder[] = [];
    state = 'unconfigured';
    decodeQueueSize = 0;
    config: Record<string, unknown> | undefined;
    chunks: { type: string; timestamp: number; data: Uint8Array }[] = [];
    readonly init: Init;

    constructor(init: Init) {
        this.init = init;
        FakeVideoDecoder.instances.push(this);
    }
    configure(config: Record<string, unknown>) : void {
        this.config = config;
        this.state = 'configured';
    }
    decode(chunk: { type: string; timestamp: number; data: Uint8Array }) : void {
        this.chunks.push(chunk);
    }
    close() : void {
        this.state = 'closed';
    }
}

class FakeChunk {
    constructor(init: object) {
        Object.assign(this, init);
    }
}

const frame = (timestamp = 0) => ({ timestamp, displayWidth: 1024, displayHeight: 576, format: 'NV12', close: vi.fn() });
const key = (timestamp: number) : AccessUnit => ({ timestamp, key: true, nalus: [Uint8Array.of(0x65, 1)], parameterSets: [SPS, PPS] });
const delta = (timestamp: number) : AccessUnit => ({ timestamp, key: false, nalus: [Uint8Array.of(0x41, 2)] });

function setup() {
    const drawImage = vi.fn();
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }) };
    const decoder = new WebCodecsDecoder(canvasSink(canvas as unknown as HTMLCanvasElement), { maxDecodeQueue: 2 });

    return { canvas, drawImage, decoder, engines: FakeVideoDecoder.instances };
}

beforeEach(() => {
    FakeVideoDecoder.instances = [];
    vi.stubGlobal('VideoDecoder', FakeVideoDecoder);
    vi.stubGlobal('EncodedVideoChunk', FakeChunk);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('WebCodecsDecoder', () => {
    it('configures a hardware decoder from the SPS at the first key picture', () => {
        const { decoder, engines } = setup();
        decoder.push(delta(0));
        expect(engines).toHaveLength(0);
        decoder.push(key(3600));
        decoder.push(delta(7200));

        expect(engines).toHaveLength(1);
        expect(engines[0]!.config).toEqual({
            codec: 'avc1.4d401f',
            codedWidth: 1024,
            codedHeight: 576,
            hardwareAcceleration: 'prefer-hardware',
            optimizeForLatency: true,
        });
        // Annex B: the key picture carries SPS and PPS in front of the slice.
        expect(engines[0]!.chunks.map((chunk) => [chunk.type, chunk.timestamp])).toEqual([
            ['key', 40_000],
            ['delta', 80_000],
        ]);
        expect([...engines[0]!.chunks[0]!.data.subarray(0, 5)]).toEqual([0, 0, 0, 1, 0x67]);
        expect(engines[0]!.chunks[0]!.data).toHaveLength(4 + SPS.length + 4 + PPS.length + 4 + 2);
        expect([...engines[0]!.chunks[1]!.data]).toEqual([0, 0, 0, 1, 0x41, 2]);
        expect(decoder.stats()).toMatchObject({ droppedAccessUnits: 1, acceleration: null });
    });

    it('paints and closes every picture', () => {
        const { decoder, engines, drawImage, canvas } = setup();
        decoder.push(key(0));
        const first = frame();
        engines[0]!.init.output(first);
        expect(drawImage).toHaveBeenCalledWith(first, 0, 0, 1024, 576);
        expect(first.close).toHaveBeenCalledOnce();
        expect(canvas).toMatchObject({ width: 1024, height: 576 });
        expect(decoder.stats()).toMatchObject({ framesDecoded: 1, acceleration: 'hardware', frameFormat: 'NV12', fps: 1 });

        // A picture that arrives after the decoder was closed is still released.
        decoder.close();
        const late = frame();
        engines[0]!.init.output(late);
        expect(late.close).toHaveBeenCalledOnce();
        expect(drawImage).toHaveBeenCalledOnce();
        expect(engines[0]!.state).toBe('closed');
    });

    it('drops to the next key picture when decoding falls behind', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        decoder.push(delta(1));
        engines[0]!.init.output(frame());
        engines[0]!.decodeQueueSize = 3; // over the limit of 2
        decoder.push(delta(2));
        engines[0]!.decodeQueueSize = 0; // catching up does not help: the reference chain is broken
        decoder.push(delta(3));
        expect(engines[0]!.chunks).toHaveLength(2);
        expect(decoder.stats()).toMatchObject({ droppedAccessUnits: 2, skipsToKeyFrame: 1 });

        decoder.push(key(4));
        decoder.push(delta(5));
        // A fresh decoder: whatever the old one had queued is gone.
        expect(engines).toHaveLength(2);
        expect(engines[0]!.state).toBe('closed');
        expect(engines[1]!.chunks.map((chunk) => chunk.type)).toEqual(['key', 'delta']);
    });

    it('also starts over when a key picture finds the decoder behind', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        engines[0]!.init.output(frame());
        engines[0]!.decodeQueueSize = 5;
        decoder.push(key(1));
        expect(engines).toHaveLength(2);
        expect(decoder.stats().skipsToKeyFrame).toBe(1);
    });

    it('is patient with a decoder that has not produced its first picture yet', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        engines[0]!.decodeQueueSize = 40; // a hardware decoder that takes a second to start
        decoder.push(delta(1));
        decoder.push(key(2));
        expect(engines).toHaveLength(1);
        expect(engines[0]!.chunks).toHaveLength(3);
        expect(decoder.stats()).toMatchObject({ droppedAccessUnits: 0, skipsToKeyFrame: 0 });

        // But not for ever, and after the first picture the normal limit applies.
        engines[0]!.decodeQueueSize = 76;
        decoder.push(delta(3));
        expect(decoder.stats()).toMatchObject({ droppedAccessUnits: 1, skipsToKeyFrame: 1 });
    });

    it('keeps one decoder across key pictures of an unchanged stream', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        decoder.push(delta(1));
        decoder.push(key(2));
        expect(engines).toHaveLength(1);
        expect(engines[0]!.chunks).toHaveLength(3);
    });

    it('falls back to a software decoder when the hardware one fails before its first picture', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        engines[0]!.init.error(new DOMException('Unsupported configuration', 'NotSupportedError'));
        decoder.push(delta(1)); // nothing to decode it with
        decoder.push(key(2));

        expect(engines).toHaveLength(2);
        expect(engines[1]!.config).toMatchObject({ hardwareAcceleration: 'prefer-software' });
        engines[1]!.init.output(frame());
        expect(decoder.stats()).toMatchObject({
            acceleration: 'software',
            softwareFallbackReason: 'NotSupportedError: Unsupported configuration',
            decoderErrors: 1,
            droppedAccessUnits: 1,
        });
    });

    it('decodes H.265, with the VPS, SPS and PPS before a key picture', () => {
        // Camera C2's parameter sets (docs/reference-devices.md).
        const vps = base64ToBytes('QAEMAf//AWAAAAMAAAMAAAMAAAMAlqwJ');
        const sps = base64ToBytes('QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE=');
        const pps = base64ToBytes('RAHgdrAmQA==');
        const decoder = new WebCodecsDecoder(() => {}, { codec: 'h265' });
        decoder.push({ timestamp: 0, key: true, nalus: [Uint8Array.of(0x26, 0x01, 7)], parameterSets: [vps, sps, pps] });
        decoder.push({ timestamp: 3600, key: false, nalus: [Uint8Array.of(0x02, 0x01, 8)] });

        const engine = FakeVideoDecoder.instances[0]!;
        expect(engine.config).toMatchObject({ codec: 'hvc1.1.6.L150', codedWidth: 1280, codedHeight: 720, hardwareAcceleration: 'prefer-hardware' });
        const start = [0, 0, 0, 1];
        expect([...engine.chunks[0]!.data]).toEqual([...start, ...vps, ...start, ...sps, ...start, ...pps, ...start, 0x26, 0x01, 7]);
        expect([...engine.chunks[1]!.data]).toEqual([...start, 0x02, 0x01, 8]);
        expect(engine.chunks.map((chunk) => chunk.type)).toEqual(['key', 'delta']);
    });

    it('starts a fresh decoder when a key picture brings other parameter sets', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        decoder.push({ ...key(1), parameterSets: [SPS, Uint8Array.of(0x68, 0xef, 0x3c, 0x80)] });
        expect(engines).toHaveLength(2);
        expect(engines[0]!.state).toBe('closed');
    });

    it('stays with the hardware decoder after an error in a running stream', () => {
        const { decoder, engines } = setup();
        decoder.push(key(0));
        engines[0]!.init.output(frame());
        engines[0]!.init.error(new Error('decoder lost'));
        decoder.push(key(1));
        expect(engines[1]!.config).toMatchObject({ hardwareAcceleration: 'prefer-hardware' });
        expect(decoder.stats()).toMatchObject({ decoderErrors: 1, softwareFallbackReason: null });
    });
});

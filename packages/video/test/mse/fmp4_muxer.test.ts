import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import { parseSps } from '../../src/codec/h264.ts';
import type { AccessUnit } from '../../src/codec/video_codec.ts';
import { accessUnitOf, boxesOf, parseFragments, parseInit, type VideoTrack } from '../../src/hls/fmp4.ts';
import { Fmp4Muxer, initSegment, mediaSegment, mseMimeType, TRACK_ID, type Fmp4Segment } from '../../src/mse/fmp4_muxer.ts';
import { Depacketizer } from '../../src/rtsp/depacketizer.ts';
import { parseRtpPacket } from '../../src/rtsp/rtp.ts';
import { RtspParser } from '../../src/rtsp/rtsp_parser.ts';
import { findVideoTrack, parseSdp } from '../../src/rtsp/sdp.ts';
import { PPS, fragment, initSection, picture } from '../support/fmp4_builder.ts';

// A session as camera C1 sends it (see rtsp/depacketizer.test.ts), muxed for MSE and read
// back with the HLS demuxer.

const meta = JSON.parse(readFileSync(new URL('../fixtures/c1-h264.json', import.meta.url), 'utf8')) as {
    sdp: string;
    rtpChannel: number;
};
const stream = new Uint8Array(readFileSync(new URL('../fixtures/c1-h264.rtsp.bin', import.meta.url)));
const track = findVideoTrack(parseSdp(meta.sdp))!;

function recordedUnits() : AccessUnit[] {
    const units: AccessUnit[] = [];
    const depacketizer = new Depacketizer({ codec: 'h264', parameterSets: track.parameterSets, onAccessUnit: (unit) => units.push(unit) });
    for (const message of new RtspParser().push(stream)) {
        if (message.kind !== 'interleaved' || message.channel !== meta.rtpChannel) {
            continue;
        }

        const packet = parseRtpPacket(message.payload);
        if (packet && packet.payloadType === track.payloadType) {
            depacketizer.push(packet, 1000);
        }
    }

    return units;
}

/** NAL units after a 4-byte length each. */
function avcc(nalus: readonly Uint8Array[]) : Uint8Array {
    const bytes: number[] = [];
    for (const nal of nalus) {
        bytes.push((nal.length >>> 24) & 0xff, (nal.length >>> 16) & 0xff, (nal.length >>> 8) & 0xff, nal.length & 0xff, ...nal);
    }

    return new Uint8Array(bytes);
}

/**
 * A Baseline-profile SPS for a picture of whole macroblocks (POC type 2, no cropping, no VUI),
 * level 3.1. Its fields happen to need no emulation prevention bytes for the sizes used here.
 */
function spsFor(width: number, height: number) : Uint8Array {
    const bits: number[] = [];
    const put = (value: number, count: number) : void => {
        for (let bit = count - 1; bit >= 0; bit--) {
            bits.push((value >> bit) & 1);
        }
    };
    const ue = (value: number) : void => {
        const code = value + 1;
        const length = Math.floor(Math.log2(code));
        put(0, length);
        put(code, length + 1);
    };
    put(66, 8); // profile
    put(0xc0, 8); // constraint flags
    put(31, 8); // level
    ue(0); // seq_parameter_set_id
    ue(0); // log2_max_frame_num_minus4
    ue(2); // pic_order_cnt_type
    ue(1); // max_num_ref_frames
    put(0, 1); // gaps_in_frame_num_value_allowed_flag
    ue(width / 16 - 1);
    ue(height / 16 - 1);
    put(1, 1); // frame_mbs_only_flag
    put(1, 1); // direct_8x8_inference_flag
    put(0, 1); // frame_cropping_flag
    put(0, 1); // vui_parameters_present_flag
    put(1, 1); // rbsp stop bit
    while (bits.length % 8 !== 0) {
        bits.push(0);
    }

    const bytes = [0x67];
    for (let at = 0; at < bits.length; at += 8) {
        bytes.push(parseInt(bits.slice(at, at + 8).join(''), 2));
    }

    return new Uint8Array(bytes);
}

const SMALL_SPS = spsFor(320, 240);

// Camera C2's (docs/reference-devices.md): H.265 Main, level 5, 1280x720.
const C2_VPS = base64ToBytes('QAEMAf//AWAAAAMAAAMAAAMAAAMAlqwJ');
const C2_SPS = base64ToBytes('QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE=');
const C2_PPS = base64ToBytes('RAHgdrAmQA==');

const media = (segments: Fmp4Segment[]) : Extract<Fmp4Segment, { type: 'media' }>[] => segments.flatMap((segment) => (segment.type === 'media' ? [segment] : []));

/** The `avc1` sample entry's width and height, and the `tkhd`'s. */
function sizes(init: Uint8Array) : { entry: [number, number]; header: [number, number] } {
    const find = (bytes: Uint8Array, path: string[]) : Uint8Array => {
        let body = bytes;
        for (const type of path) {
            const box = boxesOf(body).find((each) => each.type === type);
            if (!box) {
                throw new Error(`no ${type}`);
            }
            body = box.body;
        }

        return body;
    };
    const stsd = find(init, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']);
    const avc1 = boxesOf(stsd.subarray(8))[0]!;
    const entry = new DataView(avc1.body.buffer, avc1.body.byteOffset);
    const tkhd = find(init, ['moov', 'trak', 'tkhd']);
    const header = new DataView(tkhd.buffer, tkhd.byteOffset);

    return { entry: [entry.getUint16(24), entry.getUint16(26)], header: [header.getUint32(76) / 0x1_0000, header.getUint32(80) / 0x1_0000] };
}

describe('mseMimeType', () => {
    it('takes the codec string from the SPS', () => {
        expect(mseMimeType('h264', track.parameterSets)).toBe('video/mp4; codecs="avc1.4d401f"');
        expect(mseMimeType('h265', [C2_VPS, C2_SPS, C2_PPS])).toBe('video/mp4; codecs="hvc1.1.6.L150"');
    });
});

describe('initSegment', () => {
    it('describes one H.264 track with the parameter sets in avcC', () => {
        const init = initSegment('h264', track.parameterSets, 90_000);
        expect(boxesOf(init).map((box) => box.type)).toEqual(['ftyp', 'moov']);

        const parsed = parseInit(init)!;
        expect(parsed).toMatchObject({ id: TRACK_ID, timescale: 90_000, lengthSize: 4, defaults: { duration: 0, size: 0, flags: 0 } });
        expect([parsed.sps, parsed.pps]).toEqual(track.parameterSets);
        expect(sizes(init)).toEqual({ entry: [1024, 576], header: [1024, 576] });
    });
});

describe('mediaSegment', () => {
    const parsed = parseInit(initSegment('h264', [SMALL_SPS, PPS], 90_000))!;

    it('writes the samples one after the other from the decode time, without parameter sets and delimiters', () => {
        const decodeTime = 2 ** 33 + 1234; // past 32 bits: tfdt version 1
        const segment = mediaSegment('h264', 7, decodeTime, [
            { duration: 3000, key: true, nalus: picture(true, 1) },
            { duration: 3003, key: false, nalus: picture(false, 2) },
            { duration: 2997, key: false, nalus: picture(false, 3) },
        ]);
        expect(boxesOf(segment).map((box) => box.type)).toEqual(['moof', 'mdat']);

        const samples = parseFragments(segment, parsed);
        expect(samples.map(({ decodeTime: time, duration, key, compositionOffset }) => ({ time, duration, key, compositionOffset }))).toEqual([
            { time: decodeTime, duration: 3000, key: true, compositionOffset: 0 },
            { time: decodeTime + 3000, duration: 3003, key: false, compositionOffset: 0 },
            { time: decodeTime + 6003, duration: 2997, key: false, compositionOffset: 0 },
        ]);
        // The IDR slice alone: the delimiter and the in-band SPS and PPS are left out.
        expect(samples[0]!.data).toEqual(avcc([new Uint8Array([0x65, 1])]));
        expect(samples[1]!.data).toEqual(avcc([new Uint8Array([0x41, 2])]));

        const mfhd = boxesOf(boxesOf(segment)[0]!.body).find((box) => box.type === 'mfhd')!;
        expect(new DataView(mfhd.body.buffer, mfhd.body.byteOffset).getUint32(4)).toBe(7);
    });
});

describe('Fmp4Muxer', () => {
    it('muxes the recorded pictures on a contiguous timeline, each as long as the interval before it', () => {
        const units = recordedUnits();
        expect(units).toHaveLength(79);

        const segments = new Fmp4Muxer('h264', 90_000).mux(units);
        expect(segments.map((segment) => segment.type)).toEqual(['init', 'media']);
        const init = segments[0]!;
        if (init.type !== 'init') {
            throw new Error('no initialisation segment');
        }
        expect(init.mimeType).toBe('video/mp4; codecs="avc1.4d401f"');
        expect(init.stream).toMatchObject({ width: 1024, height: 576 });

        const parsed = parseInit(init.bytes)!;
        expect([parsed.sps, parsed.pps]).toEqual(units[0]!.parameterSets);

        const samples = parseFragments(media(segments)[0]!.bytes, parsed);
        expect(samples).toHaveLength(79);
        let time = 0;
        for (const [index, sample] of samples.entries()) {
            const unit = units[index]!;
            // The first one has no interval before it: 1/25 s.
            const duration = index === 0 ? 3600 : unit.timestamp - units[index - 1]!.timestamp;
            expect({ decodeTime: sample.decodeTime, duration: sample.duration, key: sample.key }).toEqual({ decodeTime: time, duration, key: unit.key });
            expect(sample.data).toEqual(avcc(unit.nalus));
            time += duration;
        }
        expect(samples.filter((sample) => sample.key)).toHaveLength(3);

        // What the pipeline is told of each picture: seconds on that timeline, and the arrival time.
        const muxed = media(segments)[0]!.samples;
        expect(muxed[1]).toEqual({ time: 3600 / 90_000, duration: (units[1]!.timestamp - units[0]!.timestamp) / 90_000, key: false, receivedAt: 1000 });
    });

    it('gives the same samples when the units come one by one, in numbered segments', () => {
        const units = recordedUnits();
        const muxer = new Fmp4Muxer('h264');
        const segments = units.flatMap((unit) => muxer.mux([unit]));
        expect(segments.map((segment) => segment.type)).toEqual(['init', ...units.map(() => 'media')]);

        const parsed = parseInit(segments[0]!.bytes)!;
        const oneByOne = media(segments).flatMap((segment) => parseFragments(segment.bytes, parsed));
        const together = parseFragments(media(new Fmp4Muxer('h264').mux(units))[0]!.bytes, parsed);
        expect(oneByOne.map(({ decodeTime, duration, key }) => ({ decodeTime, duration, key }))).toEqual(together.map(({ decodeTime, duration, key }) => ({ decodeTime, duration, key })));

        const sequences = media(segments).slice(0, 3).map((segment) => {
            const mfhd = boxesOf(boxesOf(segment.bytes)[0]!.body).find((box) => box.type === 'mfhd')!;

            return new DataView(mfhd.body.buffer, mfhd.body.byteOffset).getUint32(4);
        });
        expect(sequences).toEqual([1, 2, 3]);
    });

    it('leaves out what comes before the first key picture with parameter sets', () => {
        const delta: AccessUnit = { timestamp: 0, key: false, nalus: [new Uint8Array([0x41, 1])] };
        const keyWithout: AccessUnit = { timestamp: 3000, key: true, nalus: [new Uint8Array([0x65, 2])] };
        const muxer = new Fmp4Muxer('h264');
        expect(muxer.mux([delta, keyWithout])).toEqual([]);

        const segments = muxer.mux([{ timestamp: 6000, key: true, nalus: [new Uint8Array([0x65, 3])], parameterSets: [SMALL_SPS, PPS] }]);
        expect(segments.map((segment) => segment.type)).toEqual(['init', 'media']);
    });

    it('starts a new initialisation segment when the picture size changes, and keeps the timeline', () => {
        const larger = spsFor(640, 480);
        expect(parseSps(larger)).toMatchObject({ width: 640, height: 480, codec: 'avc1.42c01f' });
        const units: AccessUnit[] = [
            { timestamp: 0, key: true, nalus: [new Uint8Array([0x65, 1])], parameterSets: [SMALL_SPS, PPS] },
            { timestamp: 3000, key: false, nalus: [new Uint8Array([0x41, 2])] },
            // The same parameter sets again: no new initialisation segment.
            { timestamp: 6000, key: true, nalus: [new Uint8Array([0x65, 3])], parameterSets: [SMALL_SPS, PPS] },
            { timestamp: 9000, key: true, nalus: [new Uint8Array([0x65, 4])], parameterSets: [larger, PPS] },
            { timestamp: 12_000, key: false, nalus: [new Uint8Array([0x41, 5])] },
        ];
        const segments = new Fmp4Muxer('h264').mux(units);
        expect(segments.map((segment) => segment.type)).toEqual(['init', 'media', 'init', 'media']);
        expect(sizes(segments[0]!.bytes).entry).toEqual([320, 240]);
        expect(sizes(segments[2]!.bytes).entry).toEqual([640, 480]);
        expect(parseInit(segments[2]!.bytes)!.sps).toEqual(larger);

        const before = parseFragments(segments[1]!.bytes, parseInit(segments[0]!.bytes)!);
        const after = parseFragments(segments[3]!.bytes, parseInit(segments[2]!.bytes)!);
        expect(before.map((sample) => sample.decodeTime)).toEqual([0, 3600, 6600]);
        expect(after.map((sample) => sample.decodeTime)).toEqual([9600, 12_600]);
    });

    it('writes the initialisation segment again after forgetParameters', () => {
        const muxer = new Fmp4Muxer('h264');
        const key = (timestamp: number) : AccessUnit => ({ timestamp, key: true, nalus: [new Uint8Array([0x65, 1])], parameterSets: [SMALL_SPS, PPS] });
        expect(muxer.mux([key(0)]).map((segment) => segment.type)).toEqual(['init', 'media']);
        expect(muxer.mux([key(3000)]).map((segment) => segment.type)).toEqual(['media']);

        muxer.forgetParameters();
        expect(muxer.mux([{ timestamp: 6000, key: false, nalus: [new Uint8Array([0x41, 2])] }])).toEqual([]);
        const again = muxer.mux([key(9000)]);
        expect(again.map((segment) => segment.type)).toEqual(['init', 'media']);
        expect(again[1]!.type === 'media' && again[1]!.samples[0]!.time).toBe((3600 + 3000) / 90_000);
    });

    it('throws when the parameter sets cannot be read', () => {
        expect(() => new Fmp4Muxer('h264').mux([{ timestamp: 0, key: true, nalus: [new Uint8Array([0x65, 1])], parameterSets: [new Uint8Array([0x67, 0x4d]), PPS] }])).toThrow('cannot read the stream parameters');
    });

    it('does not take a jump in the times as a duration', () => {
        const unit = (timestamp: number, key = false) : AccessUnit => (key ? { timestamp, key, nalus: [new Uint8Array([0x65, 0])], parameterSets: track.parameterSets } : { timestamp, key, nalus: [new Uint8Array([0x41, 0])] });
        const muxer = new Fmp4Muxer('h264');
        const segments = muxer.mux([unit(0, true), unit(3000), unit(3000 + 3600), unit(3000 + 3600 + 90_000 * 60), unit(1000)]);
        const samples = parseFragments(media(segments)[0]!.bytes, parseInit(segments[0]!.bytes)!);
        // 1/25 s for the first; then 3000 and 3600; a minute's jump and a step back keep the last good one.
        expect(samples.map((sample) => sample.duration)).toEqual([3600, 3000, 3600, 3600, 3600]);
    });

    it('muxes the samples of an HLS stream back into what it was', () => {
        const hlsTrack: VideoTrack = parseInit(initSection())!;
        const source = fragment(1, 0, [
            { duration: 3000, key: true, nalus: picture(true, 1) },
            { duration: 3000, key: false, nalus: picture(false, 2) },
            { duration: 3000, key: false, nalus: picture(false, 3) },
        ]);
        const parameters = { sps: hlsTrack.sps, pps: hlsTrack.pps };
        // The builder's SPS is a stand-in that parseSps cannot read: a real one in its place.
        const units = parseFragments(source, hlsTrack)
            .map((sample) => accessUnitOf(sample, hlsTrack, parameters))
            .map((unit) => (unit.key ? { ...unit, parameterSets: [SMALL_SPS, PPS] } : unit));

        const segments = new Fmp4Muxer('h264', hlsTrack.timescale).mux(units);
        const muxedTrack = parseInit(segments[0]!.bytes)!;
        const samples = parseFragments(media(segments)[0]!.bytes, muxedTrack);
        expect(samples.map((sample) => accessUnitOf(sample, muxedTrack, { sps: muxedTrack.sps, pps: muxedTrack.pps }).nalus)).toEqual(units.map((unit) => unit.nalus));
        expect(samples.map((sample) => sample.key)).toEqual([true, false, false]);
    });
});

describe('H.265', () => {
    const parameterSets = [C2_VPS, C2_SPS, C2_PPS];

    /** The first box of a sample entry of the initialisation segment, after the entry's 78 bytes of fields. */
    const sampleEntry = (init: Uint8Array) : { type: string; boxes: ReturnType<typeof boxesOf> } => {
        let body = init;
        for (const type of ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']) {
            body = boxesOf(body).find((box) => box.type === type)!.body;
        }
        const entry = boxesOf(body.subarray(8))[0]!;

        return { type: entry.type, boxes: boxesOf(entry.body.subarray(78)) };
    };

    it('describes the track with hvc1, every parameter set in hvcC', () => {
        const init = initSegment('h265', parameterSets, 90_000);
        const ftyp = boxesOf(init)[0]!;
        expect(new TextDecoder().decode(ftyp.body.subarray(8))).toBe('isomiso5iso6mp41');
        expect(sizes(init)).toEqual({ entry: [1280, 720], header: [1280, 720] });

        const entry = sampleEntry(init);
        expect(entry.type).toBe('hvc1');
        const hvcC = entry.boxes.find((box) => box.type === 'hvcC')!.body;
        // Version 1; Main (profile space 0, tier 0, profile 1); compatible with 1 and 2; no
        // constraint flags; level 150; 4:2:0 in 8 bits; one temporal layer, nested; 4-byte lengths.
        expect([...hvcC.subarray(0, 23)]).toEqual([
            1, 0x01, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0, 150, 0xf0, 0x00, 0xfc, 0xfd, 0xf8, 0xf8, 0, 0, 0x0f, 3,
        ]);
        let at = 23;
        for (const nal of parameterSets) {
            expect([...hvcC.subarray(at, at + 5)]).toEqual([0x80 | ((nal[0]! >> 1) & 0x3f), 0, 1, nal.length >> 8, nal.length & 0xff]);
            expect(hvcC.subarray(at + 5, at + 5 + nal.length)).toEqual(nal);
            at += 5 + nal.length;
        }
        expect(at).toBe(hvcC.length);
    });

    it('muxes pictures without their parameter sets and delimiters, and keeps what H.264 would take for them', () => {
        const idrNoLeading = Uint8Array.of(0x28, 0x01, 1); // IDR_N_LP: type 20, whose first byte H.264 reads as a PPS
        const stepwise = Uint8Array.of(0x08, 0x01, 2); // STSA_N: type 4, also read as a PPS by H.264's rules
        const delimiter = Uint8Array.of(0x46, 0x01, 0x50);
        const segments = new Fmp4Muxer('h265').mux([
            { timestamp: 0, key: true, nalus: [delimiter, C2_SPS, idrNoLeading], parameterSets },
            { timestamp: 3600, key: false, nalus: [stepwise] },
        ]);
        expect(segments.map((segment) => segment.type)).toEqual(['init', 'media']);
        const init = segments[0]!;
        expect(init.type === 'init' && init.mimeType).toBe('video/mp4; codecs="hvc1.1.6.L150"');

        // The HLS reader takes only H.264 tracks; its sample reading works on any track.
        const samples = parseFragments(media(segments)[0]!.bytes, { id: TRACK_ID, timescale: 90_000, lengthSize: 4, sps: undefined, pps: undefined, defaults: { duration: 0, size: 0, flags: 0 } });
        expect(samples.map((sample) => [sample.key, [...sample.data]])).toEqual([
            [true, [...avcc([idrNoLeading])]],
            [false, [...avcc([stepwise])]],
        ]);
    });
});

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { concatBytes } from '@tilez/util';
import { parseSps } from '../../src/codec/h264.ts';
import { codecRules, toAnnexB, type AccessUnit } from '../../src/codec/video_codec.ts';
import { Depacketizer } from '../../src/rtsp/depacketizer.ts';
import { parseRtpPacket, type RtpPacket } from '../../src/rtsp/rtp.ts';
import { RtspParser } from '../../src/rtsp/rtsp_parser.ts';
import { findVideoTrack, parseSdp } from '../../src/rtsp/sdp.ts';

const SPS = Uint8Array.of(0x67, 0x4d, 0x40, 0x1f);
const PPS = Uint8Array.of(0x68, 0xee, 0x3c, 0x80);
const IDR = Uint8Array.of(0x65, 1, 2, 3, 4, 5, 6, 7, 8, 9);
const SLICE = Uint8Array.of(0x41, 9, 8, 7, 6, 5, 4);

function setup(parameterSets: Uint8Array[] = [SPS, PPS], codec: 'h264' | 'h265' = 'h264') {
    const units: AccessUnit[] = [];
    const depacketizer = new Depacketizer({ codec, parameterSets, onAccessUnit: (unit) => units.push(unit) });
    let sequence = 65_530; // wraps during most tests
    const send = (timestamp: number, payload: Uint8Array, marker = true, skip = 0) : void => {
        sequence = (sequence + 1 + skip) & 0xffff;
        depacketizer.push({ payloadType: 96, marker, sequenceNumber: sequence, timestamp, ssrc: 1, payload });
    };

    return { units, depacketizer, send };
}

const stapA = (...nalus: Uint8Array[]) : Uint8Array =>
    concatBytes([Uint8Array.of(0x18), ...nalus.flatMap((nal) => [Uint8Array.of(nal.length >> 8, nal.length & 0xff), nal])]);

/** Splits a NAL unit into FU-A payloads of `size` data bytes. */
function fuA(nal: Uint8Array, size: number) : Uint8Array[] {
    const indicator = (nal[0]! & 0xe0) | 28;
    const type = nal[0]! & 0x1f;
    const parts: Uint8Array[] = [];
    for (let offset = 1; offset < nal.length; offset += size) {
        const start = offset === 1 ? 0x80 : 0;
        const end = offset + size >= nal.length ? 0x40 : 0;
        parts.push(concatBytes([Uint8Array.of(indicator, start | end | type), nal.subarray(offset, offset + size)]));
    }
    return parts;
}

describe('Depacketizer with H.264', () => {
    it('emits a single NAL unit packet as one picture', () => {
        const { units, send } = setup();
        send(1000, IDR);
        expect(units).toEqual([{ timestamp: 0, key: true, nalus: [IDR], parameterSets: [SPS, PPS] }]);
    });

    it('unpacks STAP-A and takes the parameter sets from the stream', () => {
        const { units, send } = setup([]);
        const inBandSps = Uint8Array.of(0x67, 0x64, 0x00, 0x28);
        send(1000, stapA(inBandSps, PPS, IDR));
        expect(units).toEqual([{ timestamp: 0, key: true, nalus: [IDR], parameterSets: [inBandSps, PPS] }]);
    });

    it('reassembles FU-A fragments', () => {
        const { units, send } = setup();
        const parts = fuA(IDR, 4);
        expect(parts).toHaveLength(3);
        for (const [index, part] of parts.entries()) {
            send(1000, part, index === parts.length - 1);
        }
        expect(units).toHaveLength(1);
        expect(units[0]!.nalus).toEqual([IDR]);
        expect(units[0]!.key).toBe(true);
    });

    it('collects several NAL units of one picture and ends it at the marker', () => {
        const { units, send } = setup();
        const sei = Uint8Array.of(0x06, 5, 1, 0x80);
        send(1000, Uint8Array.of(0x09, 0xf0), false); // access unit delimiter: taken out
        send(1000, sei, false);
        send(1000, IDR, true);
        expect(units).toHaveLength(1);
        expect(units[0]!.nalus).toEqual([sei, IDR]);
    });

    it('ends a picture when the timestamp changes without a marker', () => {
        const { units, send } = setup();
        send(1000, IDR, false);
        expect(units).toHaveLength(0);
        send(4600, SLICE, false);
        expect(units.map((unit) => unit.timestamp)).toEqual([0]);
        send(8200, SLICE, false);
        expect(units.map((unit) => unit.timestamp)).toEqual([0, 3600]);
    });

    it('drops pictures until the first key picture, and key pictures without parameter sets', () => {
        const { units, send, depacketizer } = setup([]);
        send(1000, SLICE);
        send(2000, IDR); // no SPS/PPS known yet
        send(3000, SLICE);
        send(4000, stapA(SPS, PPS), false);
        send(4000, IDR);
        send(5000, SLICE);
        expect(units.map((unit) => [unit.timestamp, unit.key])).toEqual([
            [3000, true],
            [4000, false],
        ]);
        expect(depacketizer.stats).toMatchObject({ accessUnits: 2, keyFrames: 1, droppedAccessUnits: 3 });
    });

    it('after packet loss drops the damaged picture and everything up to the next key picture', () => {
        const { units, send, depacketizer } = setup();
        send(0, IDR);
        const [first, , last] = fuA(concatBytes([SLICE, SLICE]), 5);
        send(3600, first!, false);
        send(3600, last!, true, 1); // the middle fragment is lost
        send(7200, SLICE);
        send(10_800, IDR);
        send(14_400, SLICE);
        expect(units.map((unit) => unit.timestamp)).toEqual([0, 10_800, 14_400]);
        expect(depacketizer.stats).toMatchObject({ lostPackets: 1, droppedAccessUnits: 2 });
    });

    it('ignores a late packet', () => {
        const { units, depacketizer } = setup();
        const packet = (sequenceNumber: number, timestamp: number, payload: Uint8Array) : RtpPacket => ({
            payloadType: 96,
            marker: true,
            sequenceNumber,
            timestamp,
            ssrc: 1,
            payload,
        });
        depacketizer.push(packet(10, 0, IDR));
        depacketizer.push(packet(11, 3600, SLICE));
        depacketizer.push(packet(9, 0, SLICE));
        depacketizer.push(packet(12, 7200, SLICE));
        expect(units).toHaveLength(3);
        expect(depacketizer.stats.lostPackets).toBe(0);
    });

    it('unwraps the 32-bit RTP timestamp', () => {
        const { units, send } = setup();
        send(0xffff_ff00, IDR);
        send(0x0000_0100, SLICE);
        send(0x0000_0f10, SLICE);
        expect(units.map((unit) => unit.timestamp)).toEqual([0, 0x200, 0x1010]);
    });
});

// H.265 NAL units: a two-byte header, the type in bits 1 to 6 of the first byte, the temporal id
// plus one in the low bits of the second.
const VPS = Uint8Array.of(0x40, 0x01, 0x0c, 0x01);
const H265_SPS = Uint8Array.of(0x42, 0x01, 0x01, 0x01);
const H265_PPS = Uint8Array.of(0x44, 0x01, 0xc1, 0x72);
const IDR_W_RADL = Uint8Array.of(0x26, 0x01, 1, 2, 3, 4, 5, 6, 7, 8, 9);
const CRA = Uint8Array.of(0x2a, 0x01, 9, 9, 9);
const TRAIL_R = Uint8Array.of(0x02, 0x01, 9, 8, 7, 6);
const PREFIX_SEI = Uint8Array.of(0x4e, 0x01, 5, 1, 0x80);

/** An aggregation packet (RFC 7798 §4.4.2): payload header of type 48, each NAL unit after its size. */
const aggregation = (...nalus: Uint8Array[]) : Uint8Array =>
    concatBytes([Uint8Array.of(0x60, 0x01), ...nalus.flatMap((nal) => [Uint8Array.of(nal.length >> 8, nal.length & 0xff), nal])]);

/** Splits a NAL unit into fragmentation units (RFC 7798 §4.4.3) of `size` data bytes. */
function fu(nal: Uint8Array, size: number) : Uint8Array[] {
    const header = [(nal[0]! & 0x81) | (49 << 1), nal[1]!];
    const type = (nal[0]! >> 1) & 0x3f;
    const parts: Uint8Array[] = [];
    for (let offset = 2; offset < nal.length; offset += size) {
        const start = offset === 2 ? 0x80 : 0;
        const end = offset + size >= nal.length ? 0x40 : 0;
        parts.push(concatBytes([Uint8Array.of(...header, start | end | type), nal.subarray(offset, offset + size)]));
    }
    return parts;
}

describe('Depacketizer with H.265', () => {
    const setupH265 = (parameterSets: Uint8Array[] = [VPS, H265_SPS, H265_PPS]) => setup(parameterSets, 'h265');

    it('emits a single NAL unit packet as one picture, with the three parameter sets', () => {
        const { units, send } = setupH265();
        send(1000, IDR_W_RADL);
        expect(units).toEqual([{ timestamp: 0, key: true, nalus: [IDR_W_RADL], parameterSets: [VPS, H265_SPS, H265_PPS] }]);
    });

    it('unpacks aggregation packets and takes the parameter sets from the stream', () => {
        const { units, send } = setupH265([]);
        const inBandSps = Uint8Array.of(0x42, 0x01, 0x01, 0x02);
        send(1000, aggregation(VPS, inBandSps, H265_PPS), false);
        send(1000, aggregation(PREFIX_SEI, IDR_W_RADL));
        expect(units).toEqual([{ timestamp: 0, key: true, nalus: [PREFIX_SEI, IDR_W_RADL], parameterSets: [VPS, inBandSps, H265_PPS] }]);
    });

    it('reassembles fragmentation units, the NAL header rebuilt with its layer and temporal id', () => {
        const { units, send } = setupH265();
        // nuh_layer_id with its top bit set, temporal id 2.
        const nal = Uint8Array.of(0x27, 0x03, ...Array.from({ length: 20 }, (_, index) => index));
        const parts = fu(nal, 8);
        expect(parts).toHaveLength(3);
        for (const [index, part] of parts.entries()) {
            send(1000, part, index === parts.length - 1);
        }
        expect(units).toHaveLength(1);
        expect(units[0]!.nalus).toEqual([nal]);
        expect(units[0]!.key).toBe(true);
    });

    it('starts at a CRA picture as well, and takes access unit delimiters out', () => {
        const { units, send } = setupH265();
        send(1000, TRAIL_R);
        send(4600, Uint8Array.of(0x46, 0x01, 0x50), false); // access unit delimiter
        send(4600, CRA);
        send(8200, TRAIL_R);
        expect(units.map((unit) => [unit.timestamp, unit.key, unit.nalus])).toEqual([
            [3600, true, [CRA]],
            [7200, false, [TRAIL_R]],
        ]);
    });

    it('counts PACI packets as not handled', () => {
        const { units, send, depacketizer } = setupH265();
        send(1000, Uint8Array.of(0x64, 0x01, 0, 0, 0x26, 0x01, 1));
        expect(units).toHaveLength(0);
        expect(depacketizer.stats.unsupportedPackets).toBe(1);
    });

    it('drops what follows a lost fragment up to the next key picture', () => {
        const { units, send, depacketizer } = setupH265();
        send(0, IDR_W_RADL);
        const [first, , last] = fu(concatBytes([TRAIL_R, TRAIL_R]), 4);
        send(3600, first!, false);
        send(3600, last!, true, 1); // the middle fragment is lost
        send(7200, TRAIL_R);
        send(10_800, IDR_W_RADL);
        expect(units.map((unit) => unit.timestamp)).toEqual([0, 10_800]);
        expect(depacketizer.stats).toMatchObject({ lostPackets: 1, droppedAccessUnits: 2 });
    });

    it('takes a fragment without its start as damage', () => {
        const { units, send } = setupH265();
        send(0, IDR_W_RADL);
        send(3600, fu(TRAIL_R, 2)[1]!);
        send(7200, TRAIL_R);
        expect(units.map((unit) => unit.timestamp)).toEqual([0]);
    });
});

/**
 * A session made by scripts/make-video-fixtures.mjs, as one of the cameras tested with sends it:
 * interleaved frames as received after PLAY, depacketised as they come in chunks of
 * `chunkBytes`. `formats` counts the packets by the type in their payload header.
 */
function recorded(name: string) {
    const meta = JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as {
        sdp: string;
        rtpChannel: number;
        payloadType: number;
    };
    const stream = new Uint8Array(readFileSync(new URL(`../fixtures/${name}.rtsp.bin`, import.meta.url)));
    const track = findVideoTrack(parseSdp(meta.sdp))!;

    function depacketize(chunkBytes: number) {
        const units: AccessUnit[] = [];
        const depacketizer = new Depacketizer({ codec: track.codec, parameterSets: track.parameterSets, onAccessUnit: (unit) => units.push(unit) });
        const parser = new RtspParser();
        const formats = new Map<number, number>();
        for (let offset = 0; offset < stream.length; offset += chunkBytes) {
            for (const message of parser.push(stream.slice(offset, offset + chunkBytes))) {
                if (message.kind !== 'interleaved' || message.channel !== meta.rtpChannel) {
                    continue;
                }

                const packet = parseRtpPacket(message.payload);
                if (!packet || packet.payloadType !== meta.payloadType) {
                    throw new Error('unexpected packet in the fixture');
                }

                const format = codecRules(track.codec).nalType(packet.payload);
                formats.set(format, (formats.get(format) ?? 0) + 1);
                depacketizer.push(packet);
            }
        }
        depacketizer.flush();

        return { units, stats: depacketizer.stats, formats };
    }

    /** The pictures as one Annex B stream, parameter sets before each key picture, hashed. */
    const digest = (units: AccessUnit[]) : string => {
        const hash = createHash('sha256');
        for (const unit of units) {
            hash.update(toAnnexB(unit.key ? [...unit.parameterSets!, ...unit.nalus] : unit.nalus));
        }
        return hash.digest('hex');
    };

    return { stream, track, depacketize, digest };
}

describe('Depacketizer with a session as camera C1 sends it (H.264)', () => {
    const { stream, track, depacketize, digest } = recorded('c1-h264');

    it('describes an H.264 Main 3.1 track of 1024x576', () => {
        expect(track).toMatchObject({ codec: 'h264', payloadType: 97, clockRate: 90000, packetizationMode: 1 });
        expect(parseSps(track.parameterSets[0]!)).toMatchObject({ codec: 'avc1.4d401f', width: 1024, height: 576 });
    });

    it('contains all three payload formats', () => {
        const { formats } = depacketize(stream.length);
        // 78 single slices, 3 STAP-A (parameter sets), 6 FU-A fragments (key pictures over 64 KiB).
        expect(Object.fromEntries(formats)).toEqual({ 1: 78, 24: 3, 28: 6 });
    });

    it('yields the pictures of two complete groups', () => {
        const { units, stats } = depacketize(stream.length);
        expect(stats).toEqual({
            packets: 87,
            lostPackets: 0,
            unsupportedPackets: 0,
            accessUnits: 79,
            keyFrames: 3,
            droppedAccessUnits: 2, // the pictures before the first key picture
        });
        expect(units.flatMap((unit, i) => (unit.key ? [i] : []))).toEqual([0, 5, 78]);
        expect(units.every((unit) => unit.nalus.length === 1)).toBe(true);
        // Every NAL unit is a slice with a clear forbidden_zero_bit: type 5 in key pictures, else 1.
        expect(units.every((unit) => (unit.nalus[0]![0]! & 0x9f) === (unit.key ? 5 : 1))).toBe(true);
        // The first key picture is one NAL unit, reassembled from two FU-A fragments.
        expect(units[0]!.nalus[0]).toHaveLength(95_530);
        expect(units[0]!.parameterSets).toEqual(track.parameterSets);
        // The camera starts at about 3 pictures per second and then switches to 25.
        const timestamps = units.map((unit) => unit.timestamp);
        expect(timestamps.every((timestamp, i) => i === 0 || timestamp > timestamps[i - 1]!)).toBe(true);
        expect(timestamps.at(-1)! - timestamps[0]!).toBe(413_999);
    });

    it('produces the same Annex B stream whatever the transport chunk size', () => {
        const expected = '4dff8b18e4572473b7b58208ac8f02c581b9a6a002d9e594bc293c92b6c87bb2';
        expect(digest(depacketize(stream.length).units)).toBe(expected);
        expect(digest(depacketize(1460).units)).toBe(expected);
        expect(digest(depacketize(65_536).units)).toBe(expected);
    });
});

describe('Depacketizer with a session as camera C2 sends it (H.265)', () => {
    const { stream, track, depacketize, digest } = recorded('c2-h265');

    it('describes an H.265 Main track of 1280x720', () => {
        expect(track).toMatchObject({ codec: 'h265', payloadType: 97, clockRate: 90000 });
        expect(codecRules('h265').describe(track.parameterSets)).toMatchObject({ codec: 'hvc1.1.6.L150.90', width: 1280, height: 720 });
    });

    it('holds single NAL unit packets only: the camera sends each NAL unit whole', () => {
        const { formats } = depacketize(stream.length);
        // 150 TRAIL_R and 3 IDR_W_RADL slices, and VPS, SPS and PPS before each key picture.
        expect(Object.fromEntries(formats)).toEqual({ 1: 150, 19: 3, 32: 3, 33: 3, 34: 3 });
    });

    it('yields the pictures of two complete groups', () => {
        const { units, stats } = depacketize(stream.length);
        expect(stats).toEqual({
            packets: 162,
            lostPackets: 0,
            unsupportedPackets: 0,
            accessUnits: 152,
            keyFrames: 3,
            droppedAccessUnits: 1, // the picture before the first key picture
        });
        expect(units.flatMap((unit, i) => (unit.key ? [i] : []))).toEqual([0, 1, 151]);
        expect(units.every((unit) => unit.nalus.length === 1)).toBe(true);
        expect(units[0]!.parameterSets).toEqual(track.parameterSets);
        // 25 pictures per second.
        const timestamps = units.map((unit) => unit.timestamp);
        expect(timestamps.every((timestamp, i) => i === 0 || timestamp - timestamps[i - 1]! >= 2998)).toBe(true);
        expect(timestamps.at(-1)! - timestamps[0]!).toBe(453_002);
    });

    it('produces the same Annex B stream whatever the transport chunk size', () => {
        // FFmpeg 9.0.2 decodes this stream (152 pictures) without a warning.
        const expected = '59ca081f269eb310a695fd473c1f08447d43b93b019a3f00af9c76c35a822796';
        expect(digest(depacketize(stream.length).units)).toBe(expected);
        expect(digest(depacketize(1460).units)).toBe(expected);
        expect(digest(depacketize(65_536).units)).toBe(expected);
    });
});

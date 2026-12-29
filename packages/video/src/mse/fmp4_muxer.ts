import { NalType, nalType } from '../codec/h264.ts';
import { H265NalType, h265NalType, parseH265Sps } from '../codec/h265.ts';
import { codecRules, sameParameterSets, type AccessUnit, type StreamInfo, type VideoCodec } from '../codec/video_codec.ts';

// Fragmented MP4 (ISO/IEC 14496-12 and -15) for Media Source Extensions: an initialisation
// segment with one H.264 or H.265 track (`avc1` with the parameter sets in `avcC`, or `hvc1` with
// them in `hvcC`), and media segments (`moof` and `mdat`) with that track's pictures, NAL units
// after a 4-byte length. Only what MSE needs of a live camera: no B-frames (composition offset 0),
// no audio, no edit lists, no durations in the initialisation segment (which MSE engines read as
// a live stream).

/** The track of every segment written here. */
export const TRACK_ID = 1;

/** A sample carries one 4-byte length before each NAL unit (`avcC`'s and `hvcC`'s lengthSizeMinusOne = 3). */
const LENGTH_SIZE = 4;

/** One picture of a media segment. */
export interface Fmp4Sample {
    /** In the timescale of the initialisation segment. */
    duration: number;
    key: boolean;
    /** NAL units without start codes or lengths. Parameter sets and delimiters are left out. */
    nalus: readonly Uint8Array[];
}

/** Grows as it is written; boxes get their size when they end. */
class BoxWriter {
    #bytes = new Uint8Array(4096);
    #view = new DataView(this.#bytes.buffer);
    #length = 0;

    get length() : number {
        return this.#length;
    }

    u8(value: number) : void {
        this.#reserve(1);
        this.#view.setUint8(this.#length, value);
        this.#length += 1;
    }

    u16(value: number) : void {
        this.#reserve(2);
        this.#view.setUint16(this.#length, value);
        this.#length += 2;
    }

    u32(value: number) : void {
        this.#reserve(4);
        this.#view.setUint32(this.#length, value >>> 0);
        this.#length += 4;
    }

    u64(value: number) : void {
        this.u32(Math.floor(value / 2 ** 32));
        this.u32(value % 2 ** 32);
    }

    bytes(data: Uint8Array) : void {
        this.#reserve(data.length);
        this.#bytes.set(data, this.#length);
        this.#length += data.length;
    }

    zeros(count: number) : void {
        this.#reserve(count);
        this.#bytes.fill(0, this.#length, this.#length + count);
        this.#length += count;
    }

    ascii(text: string) : void {
        for (const character of text) {
            this.u8(character.charCodeAt(0));
        }
    }

    /** Starts a box; returns where it starts, for `end`. */
    begin(type: string) : number {
        const start = this.#length;
        this.u32(0);
        this.ascii(type);

        return start;
    }

    beginFull(type: string, version: number, flags: number) : number {
        const start = this.begin(type);
        this.u32(((version & 0xff) << 24) | (flags & 0xff_ffff));

        return start;
    }

    end(start: number) : void {
        this.#view.setUint32(start, this.#length - start);
    }

    setU32(at: number, value: number) : void {
        this.#view.setUint32(at, value >>> 0);
    }

    finish() : Uint8Array<ArrayBuffer> {
        return this.#bytes.slice(0, this.#length);
    }

    #reserve(count: number) : void {
        if (this.#length + count <= this.#bytes.length) {
            return;
        }

        let size = this.#bytes.length * 2;
        while (size < this.#length + count) {
            size *= 2;
        }

        const grown = new Uint8Array(size);
        grown.set(this.#bytes.subarray(0, this.#length));
        this.#bytes = grown;
        this.#view = new DataView(grown.buffer);
    }
}

const UNITY_MATRIX = [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000];

function writeMatrix(writer: BoxWriter) : void {
    for (const value of UNITY_MATRIX) {
        writer.u32(value);
    }
}

/** NAL units that belong in a sample: parameter sets live in the sample entry, delimiters nowhere. */
function sampleNalFilter(codec: VideoCodec) : (nal: Uint8Array) => boolean {
    const rules = codecRules(codec);

    return (nal) => {
        const type = rules.nalType(nal);

        return nal.length > 0 && !rules.parameterSetTypes.includes(type) && type !== rules.delimiterType;
    };
}

/** The MIME type for `MediaSource.isTypeSupported` and `addSourceBuffer`, codec string from the SPS. */
export function mseMimeType(codec: VideoCodec, parameterSets: readonly Uint8Array[]) : string {
    return `video/mp4; codecs="${codecRules(codec).describe(parameterSets).codec}"`;
}

/**
 * The initialisation segment of a stream with these parameter sets (NAL headers included; H.264:
 * SPS and PPS, H.265: VPS, SPS and PPS). Throws when the SPS cannot be read.
 */
export function initSegment(codec: VideoCodec, parameterSets: readonly Uint8Array[], timescale: number) : Uint8Array<ArrayBuffer> {
    const info = codecRules(codec).describe(parameterSets);
    const writer = new BoxWriter();

    const ftyp = writer.begin('ftyp');
    writer.ascii('isom');
    writer.u32(0x200);
    for (const brand of codec === 'h265' ? ['isom', 'iso5', 'iso6', 'mp41'] : ['isom', 'iso5', 'iso6', 'avc1', 'mp41']) {
        writer.ascii(brand);
    }
    writer.end(ftyp);

    const moov = writer.begin('moov');

    const mvhd = writer.beginFull('mvhd', 0, 0);
    writer.u32(0); // creation time
    writer.u32(0); // modification time
    writer.u32(1000);
    writer.u32(0); // duration: unknown, a live stream
    writer.u32(0x0001_0000); // rate 1.0
    writer.u16(0x0100); // volume 1.0
    writer.zeros(10);
    writeMatrix(writer);
    writer.zeros(24);
    writer.u32(TRACK_ID + 1); // next track id
    writer.end(mvhd);

    const trak = writer.begin('trak');
    const tkhd = writer.beginFull('tkhd', 0, 0x03); // enabled, in the movie
    writer.u32(0);
    writer.u32(0);
    writer.u32(TRACK_ID);
    writer.u32(0);
    writer.u32(0); // duration
    writer.zeros(8);
    writer.u16(0); // layer
    writer.u16(0); // alternate group
    writer.u16(0); // volume: none for video
    writer.u16(0);
    writeMatrix(writer);
    writer.u32(info.width * 0x1_0000); // 16.16 fixed point
    writer.u32(info.height * 0x1_0000);
    writer.end(tkhd);

    const mdia = writer.begin('mdia');
    const mdhd = writer.beginFull('mdhd', 0, 0);
    writer.u32(0);
    writer.u32(0);
    writer.u32(timescale);
    writer.u32(0); // duration
    writer.u16(0x55c4); // language 'und'
    writer.u16(0);
    writer.end(mdhd);

    const hdlr = writer.beginFull('hdlr', 0, 0);
    writer.u32(0);
    writer.ascii('vide');
    writer.zeros(12);
    writer.ascii('VideoHandler');
    writer.u8(0);
    writer.end(hdlr);

    const minf = writer.begin('minf');
    const vmhd = writer.beginFull('vmhd', 0, 0x01);
    writer.zeros(8); // graphics mode and colour
    writer.end(vmhd);

    const dinf = writer.begin('dinf');
    const dref = writer.beginFull('dref', 0, 0);
    writer.u32(1);
    writer.end(writer.beginFull('url ', 0, 0x01)); // the data is in this file
    writer.end(dref);
    writer.end(dinf);

    const stbl = writer.begin('stbl');
    const stsd = writer.beginFull('stsd', 0, 0);
    writer.u32(1);
    if (codec === 'h265') {
        writeHvc1(writer, parameterSets);
    } else {
        writeAvc1(writer, info, parameterSets);
    }
    writer.end(stsd);
    // The sample tables are empty: the samples are in the fragments.
    for (const type of ['stts', 'stsc', 'stco']) {
        const table = writer.beginFull(type, 0, 0);
        writer.u32(0);
        writer.end(table);
    }
    const stsz = writer.beginFull('stsz', 0, 0);
    writer.u32(0);
    writer.u32(0);
    writer.end(stsz);
    writer.end(stbl);
    writer.end(minf);
    writer.end(mdia);
    writer.end(trak);

    const mvex = writer.begin('mvex');
    const trex = writer.beginFull('trex', 0, 0);
    writer.u32(TRACK_ID);
    writer.u32(1); // sample description index
    writer.u32(0); // default duration, size and flags: every fragment gives its own
    writer.u32(0);
    writer.u32(0);
    writer.end(trex);
    writer.end(mvex);

    writer.end(moov);

    return writer.finish();
}

/** Begins a visual sample entry (ISO/IEC 14496-12 §12.1.3): its fields, before its own boxes. */
function beginVisualSampleEntry(writer: BoxWriter, type: string, info: StreamInfo) : number {
    const entry = writer.begin(type);
    writer.zeros(6);
    writer.u16(1); // data reference index
    writer.zeros(16); // pre-defined and reserved
    writer.u16(info.width);
    writer.u16(info.height);
    writer.u32(0x0048_0000); // 72 dpi
    writer.u32(0x0048_0000);
    writer.u32(0);
    writer.u16(1); // frame count
    writer.zeros(32); // compressor name
    writer.u16(0x0018); // depth
    writer.u16(0xffff); // pre-defined -1

    return entry;
}

function writeAvc1(writer: BoxWriter, info: StreamInfo, parameterSets: readonly Uint8Array[]) : void {
    const sps = parameterSets.find((nal) => nalType(nal) === NalType.Sps);
    const pps = parameterSets.find((nal) => nalType(nal) === NalType.Pps);
    if (!sps || !pps) {
        throw new Error('no sequence or picture parameter set');
    }

    const avc1 = beginVisualSampleEntry(writer, 'avc1', info);

    // The chroma and bit depth fields that High profiles may add are left out; decoders take them from the SPS.
    const avcC = writer.begin('avcC');
    writer.u8(1); // configuration version
    writer.u8(sps[1] ?? 0); // profile, compatibility and level, as in the SPS
    writer.u8(sps[2] ?? 0);
    writer.u8(sps[3] ?? 0);
    writer.u8(0xfc | (LENGTH_SIZE - 1));
    writer.u8(0xe0 | 1); // one SPS
    writer.u16(sps.length);
    writer.bytes(sps);
    writer.u8(1); // one PPS
    writer.u16(pps.length);
    writer.bytes(pps);
    writer.end(avcC);

    writer.end(avc1);
}

/** `hvc1`: the parameter sets are all in `hvcC` (ISO/IEC 14496-15 §8.3.3), none in the samples. */
function writeHvc1(writer: BoxWriter, parameterSets: readonly Uint8Array[]) : void {
    const sps = parameterSets.find((nal) => h265NalType(nal) === H265NalType.Sps);
    if (!sps) {
        throw new Error('no sequence parameter set');
    }

    const info = parseH265Sps(sps);
    const hvc1 = beginVisualSampleEntry(writer, 'hvc1', info);

    const hvcC = writer.begin('hvcC');
    writer.u8(1); // configuration version
    writer.u8((info.profileSpace << 6) | (info.tierFlag << 5) | info.profileIdc);
    writer.u32(info.compatibilityFlags);
    writer.bytes(info.constraintFlags);
    writer.u8(info.levelIdc);
    writer.u16(0xf000); // min_spatial_segmentation_idc 0: not said
    writer.u8(0xfc); // parallelismType 0: not said
    writer.u8(0xfc | info.chromaFormatIdc);
    writer.u8(0xf8 | (info.bitDepthLuma - 8));
    writer.u8(0xf8 | (info.bitDepthChroma - 8));
    writer.u16(0); // avgFrameRate: not said
    // constantFrameRate 0, then numTemporalLayers, temporalIdNested and lengthSizeMinusOne.
    writer.u8((info.temporalLayers << 3) | (info.temporalIdNested ? 0x04 : 0) | (LENGTH_SIZE - 1));
    writer.u8(parameterSets.length);
    for (const nal of parameterSets) {
        writer.u8(0x80 | h265NalType(nal)); // array_completeness: every parameter set of this type is here
        writer.u16(1);
        writer.u16(nal.length);
        writer.bytes(nal);
    }
    writer.end(hvcC);

    writer.end(hvc1);
}

const KEY_FLAGS = 0x0200_0000; // depends on no other sample
const DELTA_FLAGS = 0x0101_0000; // depends on others, not a sync sample

/**
 * A media segment: the samples one after the other from `decodeTime` (in the timescale), in one
 * `moof` with one run, then the `mdat`.
 */
export function mediaSegment(codec: VideoCodec, sequence: number, decodeTime: number, samples: readonly Fmp4Sample[]) : Uint8Array<ArrayBuffer> {
    const isSampleNal = sampleNalFilter(codec);
    const payloads = samples.map((sample) => sample.nalus.filter(isSampleNal));
    const sizes = payloads.map((nalus) => nalus.reduce((sum, nal) => sum + LENGTH_SIZE + nal.length, 0));
    const writer = new BoxWriter();

    const moof = writer.begin('moof');
    const mfhd = writer.beginFull('mfhd', 0, 0);
    writer.u32(sequence);
    writer.end(mfhd);

    const traf = writer.begin('traf');
    const tfhd = writer.beginFull('tfhd', 0, 0x02_0000); // default-base-is-moof
    writer.u32(TRACK_ID);
    writer.end(tfhd);

    const tfdt = writer.beginFull('tfdt', 1, 0);
    writer.u64(decodeTime);
    writer.end(tfdt);

    // Data offset, and each sample's duration, size and flags.
    const trun = writer.beginFull('trun', 0, 0x01 | 0x100 | 0x200 | 0x400);
    writer.u32(samples.length);
    const dataOffsetAt = writer.length;
    writer.u32(0);
    for (const [index, sample] of samples.entries()) {
        writer.u32(sample.duration);
        writer.u32(sizes[index]!);
        writer.u32(sample.key ? KEY_FLAGS : DELTA_FLAGS);
    }
    writer.end(trun);
    writer.end(traf);
    writer.end(moof);

    // The samples start after the moof and the mdat's 8-byte header.
    writer.setU32(dataOffsetAt, writer.length - moof + 8);

    const mdat = writer.begin('mdat');
    for (const nalus of payloads) {
        for (const nal of nalus) {
            writer.u32(nal.length);
            writer.bytes(nal);
        }
    }
    writer.end(mdat);

    return writer.finish();
}

/** Where a picture is on the timeline of the segments, in seconds. */
export interface MuxedSample {
    time: number;
    duration: number;
    key: boolean;
    /** The access unit's arrival time (`wallNow()`), when it had one. */
    receivedAt: number | undefined;
}

export type Fmp4Segment =
    | { type: 'init'; bytes: Uint8Array<ArrayBuffer>; mimeType: string; stream: StreamInfo }
    | { type: 'media'; bytes: Uint8Array<ArrayBuffer>; samples: MuxedSample[] };

/** Intervals longer than this (a stall, a jump in the source's times) are not taken as a picture's duration. */
const MAX_INTERVAL_S = 5;

/**
 * Turns access units into the segments of one MSE stream: an initialisation segment before the
 * first key picture and whenever the parameter sets change, and a media segment per call.
 *
 * The timeline is contiguous: every picture starts where the one before it ends, and lasts as
 * long as the interval between its own timestamp and the one before it. A picture is thus shown
 * one interval "late" on the timeline, which costs nothing live, and it can be written as soon as
 * it arrives. What it avoids: with times taken from the source, the newest picture's duration is
 * a guess, and a guess shorter than the gap to the next picture leaves a hole in the buffer;
 * a gap of more than twice the previous duration is a discontinuity to MSE (coded frame
 * processing), after which it drops every picture up to the next key picture.
 */
export class Fmp4Muxer {
    readonly codec: VideoCodec;
    readonly timescale: number;
    #parameterSets: Uint8Array[] | null = null;
    #sequence = 0;
    #nextDecodeTime = 0;
    #lastTimestamp: number | undefined;
    #lastDuration: number;

    /** `timescale`: units per second of the access units' timestamps (the RTP clock rate). */
    constructor(codec: VideoCodec, timescale = 90_000) {
        this.codec = codec;
        this.timescale = timescale;
        this.#lastDuration = Math.round(timescale / 25);
    }

    /**
     * The segments for these units, in order. Units before the first key picture with parameter
     * sets are left out. Throws when the parameter sets cannot be read.
     */
    mux(units: readonly AccessUnit[]) : Fmp4Segment[] {
        const segments: Fmp4Segment[] = [];
        let run: { decodeTime: number; samples: Fmp4Sample[]; muxed: MuxedSample[] } | null = null;
        const flush = () : void => {
            if (run && run.samples.length > 0) {
                segments.push({ type: 'media', bytes: mediaSegment(this.codec, ++this.#sequence, run.decodeTime, run.samples), samples: run.muxed });
            }
            run = null;
        };

        for (const unit of units) {
            if (unit.key && unit.parameterSets && !this.#isCurrent(unit.parameterSets)) {
                flush();
                segments.push(this.#init(unit.parameterSets));
            }
            if (!this.#parameterSets) {
                continue;
            }

            const duration = this.#durationOf(unit.timestamp);
            run ??= { decodeTime: this.#nextDecodeTime, samples: [], muxed: [] };
            run.samples.push({ duration, key: unit.key, nalus: unit.nalus });
            run.muxed.push({
                time: this.#nextDecodeTime / this.timescale,
                duration: duration / this.timescale,
                key: unit.key,
                receivedAt: unit.receivedAt,
            });
            this.#nextDecodeTime += duration;
        }

        flush();

        return segments;
    }

    /**
     * The next key picture gets an initialisation segment again, for when segments were lost on
     * the way. The timeline goes on where it was.
     */
    forgetParameters() : void {
        this.#parameterSets = null;
    }

    #isCurrent(parameterSets: readonly Uint8Array[]) : boolean {
        return this.#parameterSets !== null && sameParameterSets(this.#parameterSets, parameterSets);
    }

    #init(parameterSets: Uint8Array[]) : Fmp4Segment {
        let info: StreamInfo;
        let bytes: Uint8Array<ArrayBuffer>;
        try {
            info = codecRules(this.codec).describe(parameterSets);
            bytes = initSegment(this.codec, parameterSets, this.timescale);
        } catch (error) {
            throw new Error('cannot read the stream parameters', { cause: error });
        }

        this.#parameterSets = parameterSets;

        return { type: 'init', bytes, mimeType: `video/mp4; codecs="${info.codec}"`, stream: info };
    }

    #durationOf(timestamp: number) : number {
        const interval = this.#lastTimestamp === undefined ? undefined : timestamp - this.#lastTimestamp;
        this.#lastTimestamp = timestamp;
        if (interval !== undefined && interval > 0 && interval <= MAX_INTERVAL_S * this.timescale) {
            this.#lastDuration = interval;
        }

        return this.#lastDuration;
    }
}

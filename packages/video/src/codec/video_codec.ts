import { bytesEqual, concatBytes } from '@tilez/util';
import { NalType, nalType, parseSps } from './h264.ts';
import { H265NalType, h265NalType, isIrap, parseH265Sps } from './h265.ts';

// What the parts of a stream (depacketiser, HLS reader, decoder, muxer) need to know of the codec
// of its pictures. Both put a picture in NAL units and need parameter sets to start decoding: the
// differences are which NAL units are which, and what the parameter sets say.

/** The codecs played. */
export type VideoCodec = 'h264' | 'h265';

/** In order of preference: H.264 first, as every engine decodes it, some in software too. */
export const VIDEO_CODECS: readonly VideoCodec[] = ['h264', 'h265'];

/** As people know them, for messages. */
export const CODEC_NAMES: Readonly<Record<VideoCodec, string>> = { h264: 'H.264', h265: 'H.265' };

/** What the parameter sets of a stream say. */
export interface StreamInfo {
    /** For WebCodecs and MSE, `avc1.4d401f` or `hvc1.1.6.L93.B0`. */
    codec: string;
    /** Picture size after cropping. */
    width: number;
    height: number;
}

/** One coded picture. */
export interface AccessUnit {
    /** In the stream's clock units (the RTP timestamp unwrapped past 32 bits, or HLS's presentation time). */
    timestamp: number;
    /** True for a picture decoding can start at: H.264's IDR, H.265's IRAP. */
    key: boolean;
    /** NAL units without start codes. Parameter sets and access unit delimiters are taken out. */
    nalus: Uint8Array[];
    /** When the last packet of the picture arrived (`wallNow()`), if the caller said so. */
    receivedAt?: number;
    /** The parameter sets in force, in the order a decoder takes them (H.264: SPS, PPS; H.265: VPS, SPS, PPS); key pictures only. */
    parameterSets?: Uint8Array[];
}

export interface CodecRules {
    nalType(nal: Uint8Array) : number;
    /** The types of the parameter sets a decoder needs, in the order they go before a key picture. */
    readonly parameterSetTypes: readonly number[];
    readonly delimiterType: number;
    /** Whether a picture with a NAL unit of this type is one decoding can start at. */
    isKeyType(type: number) : boolean;
    /** The codec string and picture size, from the SPS among the parameter sets. Throws when it cannot be read. */
    describe(parameterSets: readonly Uint8Array[]) : StreamInfo;
}

function spsOf(parameterSets: readonly Uint8Array[], type: (nal: Uint8Array) => number, spsType: number) : Uint8Array {
    const sps = parameterSets.find((nal) => type(nal) === spsType);
    if (!sps) {
        throw new Error('no sequence parameter set');
    }

    return sps;
}

const H264: CodecRules = {
    nalType,
    parameterSetTypes: [NalType.Sps, NalType.Pps],
    delimiterType: NalType.AccessUnitDelimiter,
    isKeyType: (type) => type === NalType.Idr,
    describe: (parameterSets) => parseSps(spsOf(parameterSets, nalType, NalType.Sps)),
};

const H265: CodecRules = {
    nalType: h265NalType,
    parameterSetTypes: [H265NalType.Vps, H265NalType.Sps, H265NalType.Pps],
    delimiterType: H265NalType.AccessUnitDelimiter,
    isKeyType: isIrap,
    describe: (parameterSets) => parseH265Sps(spsOf(parameterSets, h265NalType, H265NalType.Sps)),
};

export const codecRules = (codec: VideoCodec) : CodecRules => (codec === 'h265' ? H265 : H264);

/** Whether two lists of parameter sets hold the same bytes, in the same order. */
export function sameParameterSets(a: readonly Uint8Array[], b: readonly Uint8Array[]) : boolean {
    return a.length === b.length && a.every((nal, index) => bytesEqual(nal, b[index]!));
}

const START_CODE = Uint8Array.of(0, 0, 0, 1);

/** Joins NAL units into an Annex B byte stream (each prefixed with a start code), H.264 and H.265 alike. */
export function toAnnexB(nalus: readonly Uint8Array[]) : Uint8Array {
    return concatBytes(nalus.flatMap((nal) => [START_CODE, nal]));
}

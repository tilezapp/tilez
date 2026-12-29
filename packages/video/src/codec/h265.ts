import { BitReader, unescapeRbsp } from './bits.ts';
import type { StreamInfo } from './video_codec.ts';

/** H.265 NAL unit types (H.265 Table 7-1) and RTP payload structures (RFC 7798) used here. */
export const H265NalType = {
    /** The pictures decoding can start at (IRAP: BLA, IDR and CRA) are of the types 16 to 23. */
    FirstIrap: 16,
    LastIrap: 23,
    Vps: 32,
    Sps: 33,
    Pps: 34,
    AccessUnitDelimiter: 35,
    AggregationPacket: 48,
    FragmentationUnit: 49,
} as const;

/** The type in the first byte of the two-byte NAL unit header. */
export const h265NalType = (nal: Uint8Array) : number => ((nal[0] ?? 0) >> 1) & 0x3f;

export const isIrap = (type: number) : boolean => type >= H265NalType.FirstIrap && type <= H265NalType.LastIrap;

/**
 * A common H.265 stream, Main profile at level 4 (1080p): what an engine is asked when the question
 * is whether it decodes H.265 at all. Diagnostics asks the same.
 */
export const H265_MAIN_CODEC = 'hvc1.1.6.L120.90';

/** What a sequence parameter set says: the stream, and the fields of an `hvcC` (ISO/IEC 14496-15 §8.3.3). */
export interface H265SpsInfo extends StreamInfo {
    profileSpace: number;
    tierFlag: number;
    profileIdc: number;
    /** `general_profile_compatibility_flag[j]` at bit 31 − j, as in the SPS. */
    compatibilityFlags: number;
    /** The six bytes of `general_constraint_indicator_flags`. */
    constraintFlags: Uint8Array;
    levelIdc: number;
    chromaFormatIdc: number;
    bitDepthLuma: number;
    bitDepthChroma: number;
    /** `sps_max_sub_layers_minus1` + 1. */
    temporalLayers: number;
    temporalIdNested: boolean;
}

const PROFILE_SPACES = ['', 'A', 'B', 'C'];

const hex = (value: number) : string => value.toString(16).toUpperCase();

/**
 * The codec string of ISO/IEC 14496-15 Annex E, for WebCodecs and MSE alike: `hvc1.1.6.L93.B0` is
 * Main profile (1), compatible with profiles 1 and 2 (the flags in reverse order, 6), Main tier at
 * level 3.1 (L93), and the first byte of the constraint flags; trailing zero bytes are left out.
 */
function codecString(sps: Omit<H265SpsInfo, 'codec'>) : string {
    let compatibility = 0;
    for (let bit = 0; bit < 32; bit++) {
        compatibility = compatibility * 2 + ((sps.compatibilityFlags >>> bit) & 1);
    }

    const constraints = [...sps.constraintFlags];
    while (constraints.length > 0 && constraints.at(-1) === 0) {
        constraints.pop();
    }

    const profile = `${PROFILE_SPACES[sps.profileSpace]}${sps.profileIdc}`;
    const level = `${sps.tierFlag ? 'H' : 'L'}${sps.levelIdc}`;

    return ['hvc1', profile, hex(compatibility), level, ...constraints.map(hex)].join('.');
}

/** Reads profile, tier, level, picture size and the fields of `hvcC` from a sequence parameter set (NAL header included). */
export function parseH265Sps(nal: Uint8Array) : H265SpsInfo {
    if (h265NalType(nal) !== H265NalType.Sps) {
        throw new Error('not a sequence parameter set');
    }

    const reader = new BitReader(unescapeRbsp(nal.subarray(2)));
    reader.skip(4); // sps_video_parameter_set_id
    const maxSubLayersMinus1 = reader.bits(3);
    const temporalIdNested = reader.bit() === 1;

    // profile_tier_level(1, sps_max_sub_layers_minus1), H.265 §7.3.3.
    const profileSpace = reader.bits(2);
    const tierFlag = reader.bit();
    const profileIdc = reader.bits(5);
    const compatibilityFlags = reader.bits(32);
    const constraintFlags = new Uint8Array(6);
    for (let index = 0; index < constraintFlags.length; index++) {
        constraintFlags[index] = reader.bits(8);
    }
    const levelIdc = reader.bits(8);

    const subLayers: { hasProfile: boolean; hasLevel: boolean }[] = [];
    for (let index = 0; index < maxSubLayersMinus1; index++) {
        subLayers.push({ hasProfile: reader.bit() === 1, hasLevel: reader.bit() === 1 });
    }
    if (maxSubLayersMinus1 > 0) {
        reader.skip(2 * (8 - maxSubLayersMinus1)); // reserved_zero_2bits
    }
    for (const subLayer of subLayers) {
        if (subLayer.hasProfile) {
            reader.skip(88); // profile space, tier, profile, compatibility and constraint flags
        }
        if (subLayer.hasLevel) {
            reader.skip(8);
        }
    }

    reader.ue(); // sps_seq_parameter_set_id
    const chromaFormatIdc = reader.ue();
    let separateColourPlane = 0;
    if (chromaFormatIdc === 3) {
        separateColourPlane = reader.bit();
    }
    const codedWidth = reader.ue();
    const codedHeight = reader.ue();

    let left = 0;
    let right = 0;
    let top = 0;
    let bottom = 0;
    if (reader.bit()) {
        left = reader.ue();
        right = reader.ue();
        top = reader.ue();
        bottom = reader.ue();
    }
    const bitDepthLuma = reader.ue() + 8;
    const bitDepthChroma = reader.ue() + 8;

    // The conformance window counts in chroma samples (H.265 Table 6-1).
    const chromaArrayType = separateColourPlane ? 0 : chromaFormatIdc;
    const unitX = chromaArrayType === 1 || chromaArrayType === 2 ? 2 : 1;
    const unitY = chromaArrayType === 1 ? 2 : 1;
    const info = {
        profileSpace,
        tierFlag,
        profileIdc,
        compatibilityFlags,
        constraintFlags,
        levelIdc,
        chromaFormatIdc,
        bitDepthLuma,
        bitDepthChroma,
        temporalLayers: maxSubLayersMinus1 + 1,
        temporalIdNested,
        width: codedWidth - unitX * (left + right),
        height: codedHeight - unitY * (top + bottom),
    };

    return { ...info, codec: codecString(info) };
}

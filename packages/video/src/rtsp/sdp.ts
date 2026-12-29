import { base64ToBytes } from '@tilez/util';
import { VIDEO_CODECS, codecRules, type VideoCodec } from '../codec/video_codec.ts';

export interface SdpMedia {
    /** `video`, `audio`, ... */
    type: string;
    protocol: string;
    payloadTypes: number[];
    /** `a=` lines of this media section; a flag attribute has an empty value. */
    attributes: [name: string, value: string][];
}

export interface SessionDescription {
    /** Session-level `a=` lines. */
    attributes: [name: string, value: string][];
    media: SdpMedia[];
}

/** A video track of a session description, in a codec that is played. */
export interface SdpVideoTrack {
    codec: VideoCodec;
    /** `a=control` of the track, unresolved. */
    control: string | undefined;
    payloadType: number;
    clockRate: number;
    /** H.264's `packetization-mode`; 0 for H.265, which has none. */
    packetizationMode: number;
    /** H.264's `profile-level-id`, six hex digits: profile, constraint flags, level. */
    profileLevelId: string | undefined;
    /**
     * From `sprop-parameter-sets` (H.264) or `sprop-vps`, `sprop-sps` and `sprop-pps` (H.265), the
     * first of each type; a camera may also (or only) send them in-band.
     */
    parameterSets: Uint8Array[];
}

function attribute(line: string) : [string, string] {
    const separator = line.indexOf(':');

    return separator < 0 ? [line, ''] : [line.slice(0, separator), line.slice(separator + 1)];
}

export function parseSdp(text: string) : SessionDescription {
    const description: SessionDescription = { attributes: [], media: [] };
    let attributes = description.attributes;
    for (const raw of text.split(/\r\n|\n|\r/)) {
        const line = raw.trim();
        if (line.length < 2 || line[1] !== '=') {
            continue;
        }

        const value = line.slice(2);
        if (line[0] === 'm') {
            const [type = '', , protocol = '', ...formats] = value.split(/\s+/);
            const media: SdpMedia = { type, protocol, payloadTypes: formats.map(Number), attributes: [] };
            description.media.push(media);
            attributes = media.attributes;
        } else if (line[0] === 'a') {
            attributes.push(attribute(value));
        }
    }
    return description;
}

export function sdpAttribute(
    attributes: readonly [string, string][],
    name: string,
    prefix = '',
) : string | undefined {
    return attributes.find(([n, v]) => n === name && v.startsWith(prefix))?.[1];
}

function formatParameters(fmtp: string | undefined) : Map<string, string> {
    const parameters = new Map<string, string>();
    // "97 profile-level-id=4d401f; packetization-mode=1; ..."
    for (const part of (fmtp ?? '').replace(/^\d+\s*/, '').split(';')) {
        const separator = part.indexOf('=');
        if (separator > 0) {
            parameters.set(part.slice(0, separator).trim().toLowerCase(), part.slice(separator + 1).trim());
        }
    }
    return parameters;
}

/** The names of a codec in `a=rtpmap`. */
const RTP_NAMES: Readonly<Record<VideoCodec, readonly string[]>> = { h264: ['H264'], h265: ['H265', 'HEVC'] };

/** The `fmtp` parameters with a codec's parameter sets, base64, each a list separated by commas. */
const PARAMETER_SET_NAMES: Readonly<Record<VideoCodec, readonly string[]>> = {
    h264: ['sprop-parameter-sets'],
    h265: ['sprop-vps', 'sprop-sps', 'sprop-pps'],
};

function parameterSetsOf(codec: VideoCodec, parameters: Map<string, string>) : Uint8Array[] {
    const rules = codecRules(codec);
    const sets: Uint8Array[] = [];
    for (const name of PARAMETER_SET_NAMES[codec]) {
        for (const encoded of (parameters.get(name) ?? '').split(',')) {
            let nal: Uint8Array;
            try {
                nal = base64ToBytes(encoded.trim());
            } catch {
                continue;
            }

            const type = rules.nalType(nal);
            if (nal.length > 0 && rules.parameterSetTypes.includes(type) && !sets.some((set) => rules.nalType(set) === type)) {
                sets.push(nal);
            }
        }
    }
    return sets;
}

/** The first video track of a description in this codec, or null when there is none. */
function findTrackOf(description: SessionDescription, codec: VideoCodec) : SdpVideoTrack | null {
    for (const media of description.media) {
        if (media.type !== 'video') {
            continue;
        }

        for (const payloadType of media.payloadTypes) {
            // "97 H264/90000"
            const rtpmap = sdpAttribute(media.attributes, 'rtpmap', `${payloadType} `);
            const match = /^\d+\s+([^/\s]+)\/(\d+)/.exec(rtpmap ?? '');
            if (!match || !RTP_NAMES[codec].includes(match[1]!.toUpperCase())) {
                continue;
            }

            const parameters = formatParameters(sdpAttribute(media.attributes, 'fmtp', `${payloadType} `));

            return {
                codec,
                control: sdpAttribute(media.attributes, 'control'),
                payloadType,
                clockRate: Number(match[2]),
                packetizationMode: codec === 'h264' ? Number(parameters.get('packetization-mode') ?? '0') : 0,
                profileLevelId: codec === 'h264' ? parameters.get('profile-level-id')?.toLowerCase() : undefined,
                parameterSets: parameterSetsOf(codec, parameters),
            };
        }
    }
    return null;
}

/**
 * The first video track in one of `codecs`, tried in their order (of preference); null when the
 * description has none.
 */
export function findVideoTrack(description: SessionDescription, codecs: readonly VideoCodec[] = VIDEO_CODECS) : SdpVideoTrack | null {
    for (const codec of codecs) {
        const track = findTrackOf(description, codec);
        if (track) {
            return track;
        }
    }
    return null;
}

/** Codec names of the video tracks, for an error message when none of them is supported. */
export function videoCodecs(description: SessionDescription) : string[] {
    return description.media
        .filter((media) => media.type === 'video')
        .flatMap((media) => media.attributes.filter(([name]) => name === 'rtpmap'))
        .map(([, value]) => /^\d+\s+([^/\s]+)/.exec(value)?.[1] ?? value);
}

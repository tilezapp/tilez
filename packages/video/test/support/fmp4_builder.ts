// Small fragmented MP4 files made for tests (video-hls.md §4): an initialisation section with an
// H.264 track and an audio track, and fragments of video and audio samples, laid out as Home
// Assistant's HLS gives them (one `traf` per track, `default-base-is-moof`, a `tfdt`).

const u32 = (value: number) : number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const u16 = (value: number) : number[] => [(value >>> 8) & 0xff, value & 0xff];
const ascii = (text: string) : number[] => [...text].map((each) => each.charCodeAt(0));

export function box(type: string, ...content: (number[] | Uint8Array)[]) : Uint8Array {
    const body = content.flatMap((part) => [...part]);
    return new Uint8Array([...u32(body.length + 8), ...ascii(type), ...body]);
}

const fullBox = (type: string, version: number, flags: number, ...content: (number[] | Uint8Array)[]) : Uint8Array => box(type, [version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff], ...content);

export const SPS = new Uint8Array([0x67, 0x4d, 0x40, 0x1f, 0xaa]);
export const PPS = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);

function track(id: number, handler: 'vide' | 'soun', timescale: number, entry: Uint8Array) : Uint8Array {
    return box('trak',
        fullBox('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(0), new Array(60).fill(0)),
        box('mdia',
            fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), u32(0)),
            fullBox('hdlr', 0, 0, u32(0), ascii(handler), new Array(12).fill(0), [0]),
            box('minf', box('stbl', fullBox('stsd', 0, 0, u32(1), entry)))));
}

/** An initialisation section: audio on track 1, H.264 on track 2 at `timescale`, with `avcC`'s SPS and PPS. */
export function initSection(timescale = 90_000) : Uint8Array {
    const avcC = box('avcC', [1, 0x4d, 0x40, 0x1f, 0xff, 0xe1], u16(SPS.length), SPS, [1], u16(PPS.length), PPS);
    const avc1 = box('avc1', new Array(78).fill(0), avcC);
    const mp4a = box('mp4a', new Array(28).fill(0));

    return new Uint8Array([...box('ftyp', ascii('iso6'), u32(0)), ...box('moov', fullBox('mvhd', 0, 0, new Array(96).fill(0)), track(1, 'soun', 44_100, mp4a), track(2, 'vide', timescale, avc1))]);
}

export interface BuiltSample {
    duration: number;
    key: boolean;
    /** NAL units, each written after a 4-byte length. */
    nalus: Uint8Array[];
}

const sampleBytes = (sample: BuiltSample) : number[] => sample.nalus.flatMap((nal) => [...u32(nal.length), ...nal]);

/** One fragment: a `moof` with an audio `traf` (one sample) and a video `traf`, then the `mdat` with both. */
export function fragment(sequence: number, decodeTime: number, samples: BuiltSample[]) : Uint8Array {
    const audio = [1, 2, 3, 4];
    const video = samples.map(sampleBytes);
    const build = (videoOffset: number, audioOffset: number) : Uint8Array => box('moof',
        fullBox('mfhd', 0, 0, u32(sequence)),
        box('traf', fullBox('tfhd', 0, 0x02_0000, u32(1)), fullBox('tfdt', 1, 0, u32(0), u32(0)), fullBox('trun', 0, 0x01 | 0x200, u32(1), u32(audioOffset), u32(audio.length))),
        box('traf',
            fullBox('tfhd', 0, 0x02_0000, u32(2)),
            fullBox('tfdt', 1, 0, u32(Math.floor(decodeTime / 2 ** 32)), u32(decodeTime >>> 0)),
            fullBox('trun', 0, 0x01 | 0x100 | 0x200 | 0x400, u32(samples.length), u32(videoOffset), samples.flatMap((sample, index) => [...u32(sample.duration), ...u32(video[index]!.length), ...u32(sample.key ? 0x0200_0000 : 0x0101_0000)]))));
    // The offsets count from the moof's start: its size, the mdat's header, then audio before video.
    const size = build(0, 0).length;
    const moof = build(size + 8 + audio.length, size + 8);

    return new Uint8Array([...moof, ...box('mdat', audio, video.flat())]);
}

/** A picture's NAL units: an IDR slice (with in-band parameter sets and a delimiter) or a plain slice. */
export const picture = (key: boolean, mark: number) : Uint8Array[] => (key ? [new Uint8Array([0x09, 0xf0]), SPS, PPS, new Uint8Array([0x65, mark])] : [new Uint8Array([0x41, mark])]);

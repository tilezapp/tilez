// QOI, "the Quite OK Image format" (qoiformat.org, specification 1.0): lossless, quick to decode on a
// display's processor, about as small as PNG for an interface. Pictures here have 3 channels.

/** An RGB picture: 3 bytes a pixel, row after row. */
export interface RgbImage {
    readonly width: number;
    readonly height: number;
    readonly rgb: Uint8Array;
}

const MAGIC = [0x71, 0x6f, 0x69, 0x66]; // "qoif"
const HEADER_SIZE = 14;
const END = [0, 0, 0, 0, 0, 0, 0, 1];
const OP_INDEX = 0x00;
const OP_DIFF = 0x40;
const OP_LUMA = 0x80;
const OP_RUN = 0xc0;
const OP_RGB = 0xfe;
const OP_RGBA = 0xff;
const MASK = 0xc0;
const MAX_RUN = 62;

const hashOf = (r: number, g: number, b: number, a: number) : number => (r * 3 + g * 5 + b * 7 + a * 11) % 64;

/** A picture as QOI, with 3 channels, sRGB. */
export function encodeQoi(image: RgbImage) : Uint8Array {
    const { width, height, rgb } = image;
    const count = width * height;

    if (rgb.length !== count * 3) {
        throw new Error(`a ${width} x ${height} picture has ${count * 3} bytes, not ${rgb.length}`);
    }

    const out = new Uint8Array(HEADER_SIZE + count * 4 + END.length);
    const view = new DataView(out.buffer);
    // The colors seen, by hash, with their alpha: an empty slot (alpha 0) never matches an RGB pixel.
    const index = new Uint8Array(64 * 4);

    out.set(MAGIC, 0);
    view.setUint32(4, width);
    view.setUint32(8, height);
    out[12] = 3;
    out[13] = 0;

    let at = HEADER_SIZE;
    let r0 = 0;
    let g0 = 0;
    let b0 = 0;
    let run = 0;

    for (let pixel = 0; pixel < count; pixel++) {
        const r = rgb[pixel * 3]!;
        const g = rgb[pixel * 3 + 1]!;
        const b = rgb[pixel * 3 + 2]!;

        if (r === r0 && g === g0 && b === b0) {
            run++;

            if (run === MAX_RUN || pixel === count - 1) {
                out[at++] = OP_RUN | (run - 1);
                run = 0;
            }

            continue;
        }

        if (run > 0) {
            out[at++] = OP_RUN | (run - 1);
            run = 0;
        }

        const hash = hashOf(r, g, b, 255);

        if (index[hash * 4] === r && index[hash * 4 + 1] === g && index[hash * 4 + 2] === b && index[hash * 4 + 3] === 255) {
            out[at++] = OP_INDEX | hash;
        } else {
            index[hash * 4] = r;
            index[hash * 4 + 1] = g;
            index[hash * 4 + 2] = b;
            index[hash * 4 + 3] = 255;

            const dr = wrap(r - r0);
            const dg = wrap(g - g0);
            const db = wrap(b - b0);
            const drg = dr - dg;
            const dbg = db - dg;

            if (dr >= -2 && dr <= 1 && dg >= -2 && dg <= 1 && db >= -2 && db <= 1) {
                out[at++] = OP_DIFF | ((dr + 2) << 4) | ((dg + 2) << 2) | (db + 2);
            } else if (dg >= -32 && dg <= 31 && drg >= -8 && drg <= 7 && dbg >= -8 && dbg <= 7) {
                out[at++] = OP_LUMA | (dg + 32);
                out[at++] = ((drg + 8) << 4) | (dbg + 8);
            } else {
                out[at++] = OP_RGB;
                out[at++] = r;
                out[at++] = g;
                out[at++] = b;
            }
        }

        r0 = r;
        g0 = g;
        b0 = b;
    }

    out.set(END, at);
    at += END.length;

    return out.slice(0, at);
}

/** A QOI picture as RGB; one with 4 channels loses its alpha. Throws for bytes that are not QOI. */
export function decodeQoi(bytes: Uint8Array) : RgbImage {
    if (bytes.length < HEADER_SIZE + END.length || MAGIC.some((byte, index) => bytes[index] !== byte)) {
        throw new Error('not a QOI picture');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(4);
    const height = view.getUint32(8);
    const count = width * height;

    if (width === 0 || height === 0 || count > 64 * 1024 * 1024) {
        throw new Error(`a QOI picture of ${width} x ${height} is not drawn`);
    }

    const rgb = new Uint8Array(count * 3);
    const index = new Uint8Array(64 * 4);
    const end = bytes.length - END.length;
    let at = HEADER_SIZE;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    let run = 0;

    for (let pixel = 0; pixel < count; pixel++) {
        if (run > 0) {
            run--;
        } else if (at < end) {
            const op = bytes[at++]!;

            if (op === OP_RGB) {
                r = bytes[at++]!;
                g = bytes[at++]!;
                b = bytes[at++]!;
            } else if (op === OP_RGBA) {
                r = bytes[at++]!;
                g = bytes[at++]!;
                b = bytes[at++]!;
                a = bytes[at++]!;
            } else if ((op & MASK) === OP_INDEX) {
                r = index[op * 4]!;
                g = index[op * 4 + 1]!;
                b = index[op * 4 + 2]!;
                a = index[op * 4 + 3]!;
            } else if ((op & MASK) === OP_DIFF) {
                r = (r + ((op >> 4) & 0x03) - 2) & 0xff;
                g = (g + ((op >> 2) & 0x03) - 2) & 0xff;
                b = (b + (op & 0x03) - 2) & 0xff;
            } else if ((op & MASK) === OP_LUMA) {
                const second = bytes[at++]!;
                const dg = (op & 0x3f) - 32;

                r = (r + dg - 8 + ((second >> 4) & 0x0f)) & 0xff;
                g = (g + dg) & 0xff;
                b = (b + dg - 8 + (second & 0x0f)) & 0xff;
            } else {
                run = op & 0x3f;
            }

            const hash = hashOf(r, g, b, a);

            index[hash * 4] = r;
            index[hash * 4 + 1] = g;
            index[hash * 4 + 2] = b;
            index[hash * 4 + 3] = a;
        }

        rgb[pixel * 3] = r;
        rgb[pixel * 3 + 1] = g;
        rgb[pixel * 3 + 2] = b;
    }

    return { width, height, rgb };
}

/** A difference of two bytes as the format counts it: wrapped around to -128 to 127. */
function wrap(difference: number) : number {
    return ((difference + 128) & 0xff) - 128;
}

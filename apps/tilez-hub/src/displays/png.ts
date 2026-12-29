import { inflateSync } from 'node:zlib';

// The PNG frames of a display page's screencast, as RGB (docs/specs/displays.md DY-24): 8-bit,
// non-interlaced, RGB or RGBA (its alpha dropped), with Node's zlib alone. After scripts/png.mjs.

export interface RgbFrame {
    readonly width: number;
    readonly height: number;
    /** 3 bytes a pixel, row after row. */
    readonly rgb: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Colour type to channels: truecolour (RGB) and truecolour with alpha (RGBA). */
const CHANNELS: Readonly<Record<number, number>> = { 2: 3, 6: 4 };

/** The Paeth predictor of the PNG specification. */
function paeth(left: number, up: number, upLeft: number) : number {
    const estimate = left + up - upLeft;
    const toLeft = Math.abs(estimate - left);
    const toUp = Math.abs(estimate - up);
    const toUpLeft = Math.abs(estimate - upLeft);

    if (toLeft <= toUp && toLeft <= toUpLeft) {
        return left;
    }

    return toUp <= toUpLeft ? up : upLeft;
}

export function decodePng(file: Uint8Array) : RgbFrame {
    const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);

    if (SIGNATURE.some((byte, index) => bytes[index] !== byte)) {
        throw new Error('not a PNG');
    }

    let header: { width: number; height: number; depth: number; colorType: number; interlace: number } | undefined;
    const data: Buffer[] = [];

    for (let at = 8; at + 8 <= bytes.length;) {
        const length = bytes.readUInt32BE(at);
        const type = bytes.toString('latin1', at + 4, at + 8);
        const body = bytes.subarray(at + 8, at + 8 + length);

        if (type === 'IHDR') {
            header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8] ?? 0, colorType: body[9] ?? 0, interlace: body[12] ?? 0 };
        } else if (type === 'IDAT') {
            data.push(body);
        }

        at += 12 + length;
    }

    const channels = header === undefined ? undefined : CHANNELS[header.colorType];

    if (!header || header.depth !== 8 || channels === undefined || header.interlace !== 0) {
        throw new Error('only 8-bit, non-interlaced RGB or RGBA PNGs');
    }

    const { width, height } = header;
    const raw = inflateSync(Buffer.concat(data));
    const stride = width * channels;
    const pixels = new Uint8Array(stride * height);

    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)] ?? 0;
        const line = y * (stride + 1) + 1;

        for (let x = 0; x < stride; x++) {
            const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
            const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
            const upLeft = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels]! : 0;
            const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, upLeft) : -1;

            if (predicted < 0) {
                throw new Error(`unknown PNG filter ${filter}`);
            }

            pixels[y * stride + x] = (raw[line + x]! + predicted) & 0xff;
        }
    }

    if (channels === 3) {
        return { width, height, rgb: pixels };
    }

    const rgb = new Uint8Array(width * height * 3);

    for (let pixel = 0; pixel < width * height; pixel++) {
        rgb[pixel * 3] = pixels[pixel * 4]!;
        rgb[pixel * 3 + 1] = pixels[pixel * 4 + 1]!;
        rgb[pixel * 3 + 2] = pixels[pixel * 4 + 2]!;
    }

    return { width, height, rgb };
}

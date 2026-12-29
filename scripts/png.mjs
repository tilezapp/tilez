// Reads and writes 8-bit PNGs, truecolour with or without alpha, with Node's zlib alone: enough to
// give an opaque PNG an alpha channel (Play's listing icon must be a 32-bit PNG) or to drop one.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Colour type to channels: truecolour (RGB) and truecolour with alpha (RGBA). */
const CHANNELS = { 2: 3, 6: 4 };

/** The Paeth predictor of the PNG specification. */
function paeth(left, up, upLeft) {
    const estimate = left + up - upLeft;
    const toLeft = Math.abs(estimate - left);
    const toUp = Math.abs(estimate - up);
    const toUpLeft = Math.abs(estimate - upLeft);
    if (toLeft <= toUp && toLeft <= toUpLeft) {
        return left;
    }

    return toUp <= toUpLeft ? up : upLeft;
}

/**
 * The pixels of an 8-bit, non-interlaced truecolour PNG, with or without alpha.
 * @returns {{ width: number, height: number, channels: 3 | 4, pixels: Buffer }}
 */
export function decodePng(file) {
    if (!file.subarray(0, 8).equals(SIGNATURE)) {
        throw new Error('not a PNG');
    }
    let header;
    const data = [];
    for (let at = 8; at < file.length;) {
        const length = file.readUInt32BE(at);
        const type = file.toString('latin1', at + 4, at + 8);
        const body = file.subarray(at + 8, at + 8 + length);
        if (type === 'IHDR') {
            header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colorType: body[9], interlace: body[12] };
        } else if (type === 'IDAT') {
            data.push(body);
        }
        at += 12 + length;
    }
    const channels = CHANNELS[header?.colorType];
    if (!header || header.depth !== 8 || !channels || header.interlace !== 0) {
        throw new Error('only 8-bit, non-interlaced RGB or RGBA PNGs');
    }

    const { width, height } = header;
    const raw = inflateSync(Buffer.concat(data));
    const stride = width * channels;
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let x = 0; x < stride; x++) {
            const left = x >= channels ? pixels[y * stride + x - channels] : 0;
            const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
            const upLeft = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
            const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter];
            if (predicted === undefined) {
                throw new Error(`unknown filter ${filter}`);
            }
            pixels[y * stride + x] = (line[x] + predicted) & 0xff;
        }
    }

    return { width, height, channels, pixels };
}

function chunk(type, body) {
    const typeAndBody = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(typeAndBody));

    return Buffer.concat([length, typeAndBody, check]);
}

/** An 8-bit PNG of these pixels, RGB (3 channels) or RGBA (4). */
export function encodePng({ width, height, channels, pixels }) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = channels === 4 ? 6 : 2;
    const stride = width * channels;
    // Each line unfiltered (filter 0): plain, and small enough for an icon.
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }

    return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * The picture made `factor` times smaller on each side, each pixel the average of the `factor` ×
 * `factor` block it stands for (a box filter): drawn at 3 × and shrunk so, small text and a scaled-down
 * screenshot come out smooth, where Chrome's own scaling of an image by a quarter is coarse.
 */
export function shrink(image, factor) {
    const { width, height, channels } = image;
    if (width % factor !== 0 || height % factor !== 0) {
        throw new Error(`${width} × ${height} is not a multiple of ${factor}`);
    }
    const small = { width: width / factor, height: height / factor, channels, pixels: Buffer.alloc((width / factor) * (height / factor) * channels) };
    const area = factor * factor;
    for (let y = 0; y < small.height; y++) {
        for (let x = 0; x < small.width; x++) {
            for (let c = 0; c < channels; c++) {
                let sum = 0;
                for (let dy = 0; dy < factor; dy++) {
                    for (let dx = 0; dx < factor; dx++) {
                        sum += image.pixels[((y * factor + dy) * width + x * factor + dx) * channels + c];
                    }
                }
                small.pixels[(y * small.width + x) * channels + c] = Math.round(sum / area);
            }
        }
    }

    return small;
}

/** The same picture with `channels` channels: an alpha channel added (opaque) for 4, dropped for 3. */
export function withChannels(image, channels) {
    if (image.channels === channels) {
        return image;
    }
    const count = image.width * image.height;
    const pixels = Buffer.alloc(count * channels);
    for (let i = 0; i < count; i++) {
        image.pixels.copy(pixels, i * channels, i * image.channels, i * image.channels + 3);
        if (channels === 4) {
            pixels[i * 4 + 3] = 0xff;
        }
    }

    return { ...image, channels, pixels };
}

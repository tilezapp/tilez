import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain script module, without types
import { decodePng, encodePng, shrink, withChannels } from '../png.mjs';

interface Image { width: number; height: number; channels: 3 | 4; pixels: Buffer }

const image = (width: number, height: number, channels: 3 | 4, values: number[]) : Image => ({ width, height, channels, pixels: Buffer.from(values) });

describe('png', () => {
    it('reads back what it writes, RGB and RGBA', () => {
        const rgb = image(2, 2, 3, [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
        const rgba = image(1, 2, 4, [1, 2, 3, 4, 250, 251, 252, 253]);

        expect(decodePng(encodePng(rgb))).toEqual(rgb);
        expect(decodePng(encodePng(rgba))).toEqual(rgba);
    });

    it('says in its header: 8 bits, truecolour with alpha (a 32-bit PNG) for 4 channels', () => {
        const file: Buffer = encodePng(image(1, 1, 4, [0, 0, 0, 255]));

        expect(file.readUInt32BE(16)).toBe(1);
        expect(file[24]).toBe(8);
        expect(file[25]).toBe(6);
    });

    it('undoes every filter: sub, up, average and Paeth', () => {
        // 2 × 5 RGB, one line per filter (0 to 4), the second pixel of each line given as its filtered bytes.
        const lines = [
            [0, 10, 20, 30, 40, 50, 60],
            [1, 5, 6, 7, 1, 1, 1],
            [2, 1, 1, 1, 2, 2, 2],
            [3, 4, 4, 4, 3, 3, 3],
            [4, 2, 2, 2, 5, 5, 5],
        ];
        const header = Buffer.alloc(13);
        header.writeUInt32BE(2, 0);
        header.writeUInt32BE(5, 4);
        header[8] = 8;
        header[9] = 2;
        // A valid chunk sequence by way of the encoder, with this IDAT in place of its own.
        const plain: Buffer = encodePng(image(2, 5, 3, new Array(30).fill(0)));
        const idatAt = plain.indexOf('IDAT') - 4;
        const idat = deflateSync(Buffer.from(lines.flat()));
        const length = Buffer.alloc(4);
        length.writeUInt32BE(idat.length);
        const file = Buffer.concat([plain.subarray(0, idatAt), length, Buffer.from('IDAT'), idat, Buffer.alloc(4), plain.subarray(plain.indexOf('IEND') - 4)]);

        const decoded: Image = decodePng(file);
        const row = (y: number) => [...decoded.pixels.subarray(y * 6, y * 6 + 6)];

        expect(row(0)).toEqual([10, 20, 30, 40, 50, 60]);
        // Sub: each byte plus the one a pixel to its left.
        expect(row(1)).toEqual([5, 6, 7, 6, 7, 8]);
        // Up: plus the byte above.
        expect(row(2)).toEqual([6, 7, 8, 8, 9, 10]);
        // Average of left and above.
        expect(row(3)).toEqual([7, 7, 8, 10, 11, 12]);
        // Paeth: the nearest of left, above and above-left to left + above - above-left (here, above).
        expect(row(4)).toEqual([9, 9, 10, 15, 16, 17]);
    });

    it('shrinks by a whole factor, each pixel the average of its block', () => {
        // 4 × 2, one channel's worth in each of R, G, B: two 2 × 2 blocks.
        const values = [[0, 10, 100, 200], [20, 30, 50, 51]];
        const big = image(4, 2, 3, values.flat().flatMap((v) => [v, v, 255 - v]));
        const small: Image = shrink(big, 2);

        expect([small.width, small.height, small.channels]).toEqual([2, 1, 3]);
        // (0 + 10 + 20 + 30) / 4 = 15; (100 + 200 + 50 + 51) / 4 = 100.25, rounded.
        expect([...small.pixels]).toEqual([15, 15, 240, 100, 100, 155]);
        expect(() => shrink(big, 3)).toThrow('not a multiple');
    });

    it('adds an opaque alpha channel, or drops it', () => {
        const rgb = image(2, 1, 3, [1, 2, 3, 4, 5, 6]);
        const rgba: Image = withChannels(rgb, 4);

        expect([...rgba.pixels]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
        expect(withChannels(rgba, 3)).toEqual(rgb);
    });
});

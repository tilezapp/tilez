import { describe, expect, it } from 'vitest';
import { decodeQoi, encodeQoi, type RgbImage } from '../src/qoi.ts';

// QOI beyond the test cases: pictures of every kind come back as they went, and bytes that are not
// QOI are refused.

/** A picture from a seeded generator: flat areas, gradients and noise, as an interface and a photo have. */
function pictureOf(width: number, height: number, seed: number) : RgbImage {
    const rgb = new Uint8Array(width * height * 3);
    let state = seed;
    const next = () : number => {
        state = (state * 1103515245 + 12345) & 0x7fffffff;

        return state;
    };

    for (let pixel = 0; pixel < width * height; pixel++) {
        const x = pixel % width;
        const kind = Math.floor(x / Math.max(1, Math.floor(width / 3)));

        for (let channel = 0; channel < 3; channel++) {
            rgb[pixel * 3 + channel] = kind === 0 ? 30 : kind === 1 ? (x * 4 + channel * 20) & 0xff : next() & 0xff;
        }
    }

    return { width, height, rgb };
}

describe('QOI', () => {
    it('brings flat areas, gradients and noise back as they went', () => {
        for (const [width, height, seed] of [[1, 1, 1], [7, 3, 2], [64, 64, 3], [251, 162, 4]] as const) {
            const picture = pictureOf(width, height, seed);

            expect(decodeQoi(encodeQoi(picture))).toEqual(picture);
        }
    });

    it('makes a flat picture small: runs of 62', () => {
        const flat = { width: 720, height: 90, rgb: new Uint8Array(720 * 90 * 3).fill(9) };

        // A run byte per 62 pixels, the header and the end.
        expect(encodeQoi(flat).length).toBeLessThan(720 * 90 / 62 + 30);
    });

    it('refuses bytes that are not QOI, and a picture whose size does not match its bytes', () => {
        expect(() => decodeQoi(Uint8Array.from([1, 2, 3]))).toThrow('not a QOI picture');
        expect(() => encodeQoi({ width: 2, height: 2, rgb: new Uint8Array(3) })).toThrow('has 12 bytes, not 3');
    });
});

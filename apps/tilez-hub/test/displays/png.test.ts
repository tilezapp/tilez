import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng } from '../../src/displays/png.ts';

// The screencast's PNG frames, as RGB (docs/specs/displays.md DY-24): every filter, RGB and RGBA.

function chunk(type: string, body: Uint8Array) : Buffer {
    const typeAndBody = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const length = Buffer.alloc(4);
    const check = Buffer.alloc(4);

    length.writeUInt32BE(body.length);
    check.writeUInt32BE(crc32(typeAndBody));

    return Buffer.concat([length, typeAndBody, check]);
}

/** A PNG of these rows, each given with its filter byte and filtered bytes already. */
function pngOf(width: number, height: number, colorType: 2 | 6, filtered: readonly number[][]) : Buffer {
    const header = Buffer.alloc(13);

    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = colorType;

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(Buffer.from(filtered.flat()))),
        chunk('IEND', new Uint8Array()),
    ]);
}

describe('a screencast frame', () => {
    it('reads RGB rows under every filter: none, sub, up, average, Paeth', () => {
        // Two pixels a row; the expected pixels are 10,20,30 and 15,25,35 on each row.
        const frame = decodePng(pngOf(2, 5, 2, [
            [0, 10, 20, 30, 15, 25, 35],
            [1, 10, 20, 30, 5, 5, 5],
            [2, 0, 0, 0, 0, 0, 0],
            [3, 5, 10, 15, 3, 3, 3],
            [4, 0, 0, 0, 0, 0, 0],
        ]));

        expect(frame.width).toBe(2);
        expect(frame.height).toBe(5);
        expect([...frame.rgb]).toEqual(Array.from({ length: 5 }, () => [10, 20, 30, 15, 25, 35]).flat());
    });

    it('drops the alpha of an RGBA frame', () => {
        const frame = decodePng(pngOf(1, 1, 6, [[0, 1, 2, 3, 255]]));

        expect([...frame.rgb]).toEqual([1, 2, 3]);
    });

    it('refuses what is not a PNG it reads', () => {
        expect(() => decodePng(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow('not a PNG');
    });
});

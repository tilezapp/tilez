import { describe, expect, it } from 'vitest';
import { PICTURE_HEADER_SIZE, encodePictureFrame } from '../src/pictures.ts';

// A picture's frame beyond the test cases: a place, size or id that its header cannot hold is refused.

describe('a picture\'s frame', () => {
    const picture = { format: 'qoi', x: 0, y: 0, width: 1, height: 1, id: 1, bytes: Uint8Array.from([1]) } as const;

    it('has the header, then the bytes', () => {
        expect(encodePictureFrame(picture).length).toBe(PICTURE_HEADER_SIZE + 1);
    });

    it('refuses a place, size or id its header cannot hold', () => {
        expect(() => encodePictureFrame({ ...picture, x: -1 })).toThrow('does not fit its header');
        expect(() => encodePictureFrame({ ...picture, width: 65536 })).toThrow('does not fit its header');
        expect(() => encodePictureFrame({ ...picture, id: 2 ** 32 })).toThrow('does not fit its header');
        expect(() => encodePictureFrame({ ...picture, y: 1.5 })).toThrow('does not fit its header');
    });
});

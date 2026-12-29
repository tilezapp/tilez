import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import { parseSps } from '../../src/codec/h264.ts';

describe('parseSps', () => {
    it('reads a Main profile SPS (camera C1, 1024x576)', () => {
        expect(parseSps(base64ToBytes('Z01AH5pkAgAk/4C3AQEBQAAA+gAAMNQnaCIRqA=='))).toEqual({
            profileIdc: 77,
            constraintFlags: 0x40,
            levelIdc: 31,
            width: 1024,
            height: 576,
            codec: 'avc1.4d401f',
        });
    });

    it('reads a High profile SPS with cropping (1920x1080)', () => {
        // x264, High 4.0: 120x68 macroblocks, 8 rows cropped at the bottom.
        expect(parseSps(base64ToBytes('Z2QAKKzZQHgCJ+XARAAAAwAEAAADAMg8YMZY'))).toMatchObject({
            profileIdc: 100,
            levelIdc: 40,
            width: 1920,
            height: 1080,
            codec: 'avc1.640028',
        });
    });

    it('rejects other NAL units and truncated data', () => {
        expect(() => parseSps(Uint8Array.of(0x68, 0xee, 0x3c, 0x80))).toThrow();
        expect(() => parseSps(Uint8Array.of(0x67, 0x4d, 0x40))).toThrow(RangeError);
    });
});

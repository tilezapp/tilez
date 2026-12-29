import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import { h265NalType, isIrap, parseH265Sps } from '../../src/codec/h265.ts';

// Parameter sets of real streams: camera C2 (docs/reference-devices.md), and x265 (FFmpeg 9.0.2)
// from FFmpeg's test pattern. The expected values were worked out from the bits by hand.
const C2_SPS = base64ToBytes('QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE=');
const CROPPED_SPS = base64ToBytes('QgEBAWAAAAMAkAAAAwAAAwB4oAKsgDAdeWVmkkyvAWgIAAADAAgAAAMAyEA=');
const MAIN10_SPS = base64ToBytes('QgEBAiAAAAMAkAAAAwAAAwA/oAUCAWk2WVmkkyvAWgIAAAMAAgAAAwAyEA==');
const SUB_LAYERS_SPS = base64ToBytes('QgECAWAAAAMAkAAAAwAAAwA8AACgCggPFlkoiUkmV4C0BAAAAwAEAAADAGQg');

describe('parseH265Sps', () => {
    it('reads the SPS of camera C2: Main, level 5, 1280x720', () => {
        expect(parseH265Sps(C2_SPS)).toEqual({
            profileSpace: 0,
            tierFlag: 0,
            profileIdc: 1,
            compatibilityFlags: 0x6000_0000,
            constraintFlags: new Uint8Array(6),
            levelIdc: 150,
            chromaFormatIdc: 1,
            bitDepthLuma: 8,
            bitDepthChroma: 8,
            temporalLayers: 1,
            temporalIdNested: true,
            width: 1280,
            height: 720,
            // All constraint bytes are zero, so none is written.
            codec: 'hvc1.1.6.L150',
        });
    });

    it('takes the conformance window off the coded size', () => {
        // x265 codes 1366 as 1368 and crops one chroma sample (2 luma samples) on the right.
        expect(parseH265Sps(CROPPED_SPS)).toMatchObject({ width: 1366, height: 768, codec: 'hvc1.1.6.L120.90' });
    });

    it('reads Main 10', () => {
        expect(parseH265Sps(MAIN10_SPS)).toMatchObject({
            profileIdc: 2,
            compatibilityFlags: 0x2000_0000,
            bitDepthLuma: 10,
            bitDepthChroma: 10,
            width: 640,
            height: 360,
            codec: 'hvc1.2.4.L63.90',
        });
    });

    it('reads past the fields of temporal sub-layers', () => {
        expect(parseH265Sps(SUB_LAYERS_SPS)).toMatchObject({
            temporalLayers: 2,
            temporalIdNested: false,
            width: 320,
            height: 240,
            codec: 'hvc1.1.6.L60.90',
        });
    });

    it('rejects other NAL units and truncated data', () => {
        expect(() => parseH265Sps(Uint8Array.of(0x44, 0x01, 0xc1, 0x72))).toThrow();
        expect(() => parseH265Sps(C2_SPS.subarray(0, 12))).toThrow(RangeError);
    });
});

describe('h265NalType', () => {
    it('reads the type from the first byte of the two-byte header', () => {
        expect([0x40, 0x42, 0x44, 0x46, 0x26, 0x28, 0x2a, 0x02, 0x60, 0x62].map((first) => h265NalType(Uint8Array.of(first, 0x01))))
            .toEqual([32, 33, 34, 35, 19, 20, 21, 1, 48, 49]);
    });

    it('takes BLA, IDR and CRA pictures as the ones to start at', () => {
        expect([16, 19, 20, 21, 23].every(isIrap)).toBe(true);
        expect([0, 1, 9, 15, 24, 32, 39].some(isIrap)).toBe(false);
    });
});

import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import { codecRules, sameParameterSets, toAnnexB } from '../../src/codec/video_codec.ts';

const H264_SPS = base64ToBytes('Z01AH5pkAgAk/4C3AQEBQAAA+gAAMNQnaCIRqA=='); // camera C1
const H264_PPS = Uint8Array.of(0x68, 0xee, 0x3c, 0x80);
const H265_VPS = base64ToBytes('QAEMAf//AWAAAAMAAAMAAAMAAAMAlqwJ'); // camera C2
const H265_SPS = base64ToBytes('QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE=');
const H265_PPS = base64ToBytes('RAHgdrAmQA==');

describe('codecRules', () => {
    it('knows the parameter sets, delimiters and key pictures of H.264', () => {
        const rules = codecRules('h264');

        expect([H264_SPS, H264_PPS].map(rules.nalType)).toEqual(rules.parameterSetTypes);
        expect(rules.delimiterType).toBe(9);
        expect(rules.isKeyType(rules.nalType(Uint8Array.of(0x65)))).toBe(true);
        expect(rules.isKeyType(rules.nalType(Uint8Array.of(0x41)))).toBe(false);
    });

    it('knows the parameter sets, delimiters and key pictures of H.265', () => {
        const rules = codecRules('h265');

        expect([H265_VPS, H265_SPS, H265_PPS].map(rules.nalType)).toEqual(rules.parameterSetTypes);
        expect(rules.delimiterType).toBe(35);
        // IDR_W_RADL and CRA start a picture to decode from; TRAIL_R does not.
        expect(rules.isKeyType(rules.nalType(Uint8Array.of(0x26, 0x01)))).toBe(true);
        expect(rules.isKeyType(rules.nalType(Uint8Array.of(0x2a, 0x01)))).toBe(true);
        expect(rules.isKeyType(rules.nalType(Uint8Array.of(0x02, 0x01)))).toBe(false);
    });

    it('describes a stream from the SPS among its parameter sets', () => {
        expect(codecRules('h264').describe([H264_SPS, H264_PPS])).toMatchObject({ codec: 'avc1.4d401f', width: 1024, height: 576 });
        expect(codecRules('h265').describe([H265_VPS, H265_SPS, H265_PPS])).toMatchObject({ codec: 'hvc1.1.6.L150', width: 1280, height: 720 });
        expect(() => codecRules('h265').describe([H265_VPS, H265_PPS])).toThrow('no sequence parameter set');
    });
});

describe('sameParameterSets', () => {
    it('compares the bytes, in order', () => {
        expect(sameParameterSets([H264_SPS, H264_PPS], [H264_SPS.slice(), H264_PPS.slice()])).toBe(true);
        expect(sameParameterSets([H264_SPS, H264_PPS], [H264_PPS, H264_SPS])).toBe(false);
        expect(sameParameterSets([H264_SPS], [H264_SPS, H264_PPS])).toBe(false);
    });
});

describe('toAnnexB', () => {
    it('prefixes every NAL unit with a start code', () => {
        expect([...toAnnexB([Uint8Array.of(0x67, 1), Uint8Array.of(0x65)])]).toEqual([0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x65]);
    });
});

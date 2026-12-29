import { describe, expect, it } from 'vitest';
import { BitReader, unescapeRbsp } from '../../src/codec/bits.ts';

describe('unescapeRbsp', () => {
    it('removes emulation prevention bytes only', () => {
        expect([...unescapeRbsp(Uint8Array.of(0, 0, 3, 1, 0, 0, 3, 0, 3, 3))]).toEqual([0, 0, 1, 0, 0, 0, 3, 3]);
    });
});

describe('BitReader', () => {
    it('reads Exp-Golomb codes, the most significant bit first', () => {
        // 1 | 010 | 011 | 00100, then four bits of padding.
        const reader = new BitReader(Uint8Array.of(0b1010_0110, 0b0100_0000));

        expect(reader.ue()).toBe(0);
        expect(reader.ue()).toBe(1);
        expect(reader.se()).toBe(-1);
        expect(reader.ue()).toBe(3);
    });

    it('reads 32 bits as an unsigned number, skips, and stops at the end', () => {
        const reader = new BitReader(Uint8Array.of(0xff, 0xff, 0xff, 0xfe, 0b1000_0000));

        expect(reader.bits(32)).toBe(0xffff_fffe);
        expect(reader.bit()).toBe(1);
        reader.skip(7);
        expect(() => reader.bit()).toThrow(RangeError);
        expect(() => new BitReader(Uint8Array.of(0)).skip(9)).toThrow(RangeError);
    });
});

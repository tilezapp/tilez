import { describe, expect, it } from 'vitest';
import { encodeVarint, ProtobufError, ProtobufMessage, ProtobufWriter, readVarint } from '../src/protobuf.ts';

const hex = (bytes: Uint8Array) : string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
const fromHex = (text: string) : Uint8Array => Uint8Array.from(text.split(' ').filter((part) => part !== '').map((part) => parseInt(part, 16)));

describe('ProtobufWriter', () => {
    // The examples of protobuf.dev's "Encoding".
    it('writes the documented examples', () => {
        expect(hex(new ProtobufWriter().uint(1, 150).finish())).toBe('08 96 01');
        expect(hex(new ProtobufWriter().string(2, 'testing').finish())).toBe('12 07 74 65 73 74 69 6e 67');
        expect(hex(new ProtobufWriter().int32(1, -2).finish())).toBe('08 fe ff ff ff ff ff ff ff ff 01');
        expect(hex(new ProtobufWriter().sint32(1, -2).finish())).toBe('08 03');
        expect(hex(new ProtobufWriter().message(3, (inner) => inner.uint(1, 150)).finish())).toBe('1a 03 08 96 01');
    });

    it('writes fixed32 and float little-endian', () => {
        expect(hex(new ProtobufWriter().fixed32(2, 0x12345678).finish())).toBe('15 78 56 34 12');
        expect(hex(new ProtobufWriter().float(2, 1).finish())).toBe('15 00 00 80 3f');
    });

    it('leaves out defaults, as proto3 does', () => {
        const bytes = new ProtobufWriter().uint(1, 0).int32(2, 0).bool(3, false).string(4, '').bytes(5, new Uint8Array(0)).fixed32(6, 0).float(7, 0).finish();
        expect(bytes.length).toBe(0);
    });

    it('keeps zeros and empty strings in repeated fields', () => {
        expect(hex(new ProtobufWriter().uints(4, [0, 3]).strings(5, ['', 'a']).finish())).toBe('20 00 20 03 2a 00 2a 01 61');
    });

    it('writes numbers beyond 32 bits', () => {
        expect(hex(new ProtobufWriter().uint(1, 2 ** 35 + 1).finish())).toBe('08 81 80 80 80 80 01');
    });

    it('refuses what protobuf cannot carry', () => {
        expect(() => new ProtobufWriter().uint(1, -1)).toThrow(ProtobufError);
        expect(() => new ProtobufWriter().uint(1, 1.5)).toThrow(ProtobufError);
        expect(() => new ProtobufWriter().uint(0, 1)).toThrow(ProtobufError);
    });
});

describe('ProtobufMessage', () => {
    it('reads what the writer wrote', () => {
        const bytes = new ProtobufWriter()
            .uint(1, 150)
            .string(2, 'Temperature')
            .fixed32(3, 899752953)
            .float(4, 24.4)
            .bool(5, true)
            .int32(6, -61)
            .sint32(7, -3)
            .uint(8, 2 ** 40)
            .message(9, (inner) => inner.string(1, 'inner'))
            .finish();
        const message = new ProtobufMessage(bytes);

        expect(message.uint32(1)).toBe(150);
        expect(message.string(2)).toBe('Temperature');
        expect(message.fixed32(3)).toBe(899752953);
        expect(message.float(4)).toBeCloseTo(24.4, 5);
        expect(message.bool(5)).toBe(true);
        expect(message.int32(6)).toBe(-61);
        expect(message.sint32(7)).toBe(-3);
        expect(message.uint64(8)).toBe(2 ** 40);
        expect(message.message(9)?.string(1)).toBe('inner');
    });

    it('gives defaults for absent fields', () => {
        const message = new ProtobufMessage(new Uint8Array(0));

        expect(message.uint32(1)).toBe(0);
        expect(message.string(2)).toBe('');
        expect(message.bool(3)).toBe(false);
        expect(message.float(4)).toBe(0);
        expect(message.message(5)).toBeUndefined();
        expect(message.has(1)).toBe(false);
    });

    it('takes the last of a repeated scalar', () => {
        expect(new ProtobufMessage(fromHex('08 01 08 02')).uint32(1)).toBe(2);
    });

    it('reads repeated numbers packed or one field each', () => {
        // protobuf.dev's packed example: 3, 270, 86942.
        expect(new ProtobufMessage(fromHex('22 06 03 8e 02 9e a7 05')).uint32s(4)).toEqual([3, 270, 86942]);
        expect(new ProtobufMessage(fromHex('20 03 20 8e 02')).uint32s(4)).toEqual([3, 270]);
    });

    it('reads repeated strings and messages', () => {
        const bytes = new ProtobufWriter().string(1, 'a').string(1, 'b').message(2, (inner) => inner.uint(1, 1)).message(2, (inner) => inner.uint(1, 2)).finish();
        const message = new ProtobufMessage(bytes);

        expect(message.strings(1)).toEqual(['a', 'b']);
        expect(message.messages(2).map((each) => each.uint32(1))).toEqual([1, 2]);
    });

    it('skips fixed64 fields it is not asked for', () => {
        const message = new ProtobufMessage(fromHex('09 01 02 03 04 05 06 07 08 10 05'));

        expect(message.uint32(2)).toBe(5);
        expect(message.fields(1)[0]?.low).toBe(0x04030201);
    });

    it('refuses what is cut off or not proto3', () => {
        expect(() => new ProtobufMessage(fromHex('08'))).toThrow(ProtobufError);
        expect(() => new ProtobufMessage(fromHex('12 05 61'))).toThrow(ProtobufError);
        expect(() => new ProtobufMessage(fromHex('15 01 02'))).toThrow(ProtobufError);
        expect(() => new ProtobufMessage(fromHex('0b'))).toThrow(ProtobufError);
        expect(() => new ProtobufMessage(fromHex('00 01'))).toThrow(ProtobufError);
    });
});

describe('varints on their own', () => {
    it('round-trip', () => {
        for (const value of [0, 1, 127, 128, 300, 2 ** 31, 2 ** 32 + 7]) {
            const bytes = encodeVarint(value);
            const read = readVarint(bytes, 0);

            expect(read.high * 2 ** 32 + read.low).toBe(value);
            expect(read.end).toBe(bytes.length);
        }
    });

    it('refuse more than ten bytes', () => {
        expect(() => readVarint(new Uint8Array(11).fill(0xff), 0)).toThrow(ProtobufError);
    });
});

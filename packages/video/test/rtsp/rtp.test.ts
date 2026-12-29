import { describe, expect, it } from 'vitest';
import { parseRtpPacket } from '../../src/rtsp/rtp.ts';

describe('parseRtpPacket', () => {
    it('reads the fixed header', () => {
        const packet = parseRtpPacket(
            Uint8Array.of(0x80, 0xe1, 0x12, 0x34, 0xff, 0xff, 0xff, 0xfe, 0xde, 0xad, 0xbe, 0xef, 9, 8, 7),
        );
        expect(packet).toEqual({
            payloadType: 97,
            marker: true,
            sequenceNumber: 0x1234,
            timestamp: 0xfffffffe,
            ssrc: 0xdeadbeef,
            payload: Uint8Array.of(9, 8, 7),
        });
    });

    it('skips CSRC entries, a header extension and padding', () => {
        const packet = parseRtpPacket(
            Uint8Array.of(
                0xb1, 0x60, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, // V=2, P, X, CC=1
                0, 0, 0, 4, // CSRC
                0xbe, 0xde, 0, 1, 1, 2, 3, 4, // extension with one word
                42, 43, // payload
                0, 0, 3, // padding, last byte is its length
            ),
        );
        expect(packet).toMatchObject({ payloadType: 96, marker: false, payload: Uint8Array.of(42, 43) });
    });

    it('rejects short packets and other versions', () => {
        expect(parseRtpPacket(new Uint8Array(11))).toBeNull();
        expect(parseRtpPacket(new Uint8Array(12))).toBeNull(); // version 0
        const padded = new Uint8Array(13);
        padded[0] = 0xa0;
        padded[12] = 200; // more padding than there are bytes
        expect(parseRtpPacket(padded)).toBeNull();
    });
});

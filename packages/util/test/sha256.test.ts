import { describe, expect, it } from 'vitest';
import { utf8Encode as utf8 } from '../src/bytes.ts';
import { hmacSha256, sha256, toHex } from '../src/sha256.ts';

// The standard test vectors: FIPS 180-4's examples for SHA-256, RFC 4231 for HMAC-SHA-256.

describe('sha256', () => {
    it('hashes the FIPS 180-4 examples', () => {
        expect(toHex(sha256(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(toHex(sha256('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(toHex(sha256('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    });

    it('hashes a million a\'s, across many blocks, and the block edges', () => {
        expect(toHex(sha256('a'.repeat(1_000_000)))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
        // 55, 56 and 64 bytes: the length's last place in a block, and a block of its own.
        for (const length of [55, 56, 63, 64, 65]) {
            expect(sha256('x'.repeat(length))).toHaveLength(32);
        }
        expect(toHex(sha256('x'.repeat(64)))).not.toBe(toHex(sha256('x'.repeat(65))));
    });

    it('hashes UTF-8', () => {
        expect(toHex(sha256('é'))).toBe(toHex(sha256(utf8('é'))));
    });
});

describe('hmacSha256 (RFC 4231)', () => {
    const bytes = (hex: string) : Uint8Array => new Uint8Array(hex.match(/../g)!.map((byte) => Number.parseInt(byte, 16)));

    it('gives the RFC\'s test cases 1, 2 and 6', () => {
        expect(toHex(hmacSha256(bytes('0b'.repeat(20)), 'Hi There'))).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
        expect(toHex(hmacSha256('Jefe', 'what do ya want for nothing?'))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
        // A key longer than a block is hashed first.
        expect(toHex(hmacSha256(bytes('aa'.repeat(131)), 'Test Using Larger Than Block-Size Key - Hash Key First'))).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54');
    });
});

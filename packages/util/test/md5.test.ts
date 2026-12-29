import { describe, expect, it } from 'vitest';
import { md5, toHex } from '../src/index.ts';

describe('md5', () => {
    it('gives the test suite of RFC 1321 (A.5)', () => {
        expect(toHex(md5(''))).toBe('d41d8cd98f00b204e9800998ecf8427e');
        expect(toHex(md5('a'))).toBe('0cc175b9c0f1b6a831c399e269772661');
        expect(toHex(md5('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72');
        expect(toHex(md5('message digest'))).toBe('f96b697d7cb7938d525a2f31aaf161d0');
        expect(toHex(md5('abcdefghijklmnopqrstuvwxyz'))).toBe('c3fcd3d76192e4007dfb496cca67e13b');
        expect(toHex(md5('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'))).toBe('d174ab98d277d9f5a5611c2c9f419d9f');
        expect(toHex(md5('12345678901234567890123456789012345678901234567890123456789012345678901234567890'))).toBe('57edf4a22be3c955ac49da2e2107b67a');
    });

    it('pads across a block boundary (55, 56 and 64 bytes)', () => {
        expect(toHex(md5('a'.repeat(55)))).toBe('ef1772b6dff9a122358552954ad0df65');
        expect(toHex(md5('a'.repeat(56)))).toBe('3b0c8ac703f828b04c6c197006d17218');
        expect(toHex(md5('a'.repeat(64)))).toBe('014842d480b571495a4a0363793f7367');
    });

    it('takes a text as UTF-8', () => {
        expect(md5('é')).toEqual(md5(new Uint8Array([0xc3, 0xa9])));
    });
});

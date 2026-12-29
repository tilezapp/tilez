import { utf8Encode as utf8 } from './bytes.ts';

// MD5 (RFC 1321) in plain TypeScript, synchronous. Not for anything that needs a secure hash: for
// protocols that still use it, such as a camera's RTSP Digest authentication (RFC 2617), which
// `crypto.subtle` does not offer.

// The per-step shifts and constants (RFC 1321 §3.4: T[i] = floor(2^32 · |sin(i + 1)|)).
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const T = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

const rotl = (x: number, n: number) : number => (x << n) | (x >>> (32 - n));

/** The MD5 digest of `data` (a text as UTF-8): 16 bytes. */
export function md5(data: Uint8Array | string) : Uint8Array {
    const bytes = typeof data === 'string' ? utf8(data) : data;
    // The message, a 1 bit, zeros up to 56 bytes mod 64, and its length in bits (64 bits, little-endian).
    const length = (((bytes.length + 8) >>> 6) + 1) << 6;
    const padded = new Uint8Array(length);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(length - 8, (bytes.length * 8) >>> 0, true);
    view.setUint32(length - 4, Math.floor(bytes.length / 0x20000000), true);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;
    const m = new Uint32Array(16);
    for (let offset = 0; offset < length; offset += 64) {
        for (let i = 0; i < 16; i++) {
            m[i] = view.getUint32(offset + i * 4, true);
        }

        let a = a0;
        let b = b0;
        let c = c0;
        let d = d0;
        for (let i = 0; i < 64; i++) {
            const round = i >>> 4;
            let f: number;
            let g: number;
            if (round === 0) {
                f = (b & c) | (~b & d);
                g = i;
            } else if (round === 1) {
                f = (d & b) | (~d & c);
                g = (5 * i + 1) & 15;
            } else if (round === 2) {
                f = b ^ c ^ d;
                g = (3 * i + 5) & 15;
            } else {
                f = c ^ (b | ~d);
                g = (7 * i) & 15;
            }

            const next = d;
            d = c;
            c = b;
            b = (b + rotl((a + f + T[i]! + m[g]!) | 0, S[(round << 2) | (i & 3)]!)) | 0;
            a = next;
        }

        a0 = (a0 + a) | 0;
        b0 = (b0 + b) | 0;
        c0 = (c0 + c) | 0;
        d0 = (d0 + d) | 0;
    }

    const digest = new Uint8Array(16);
    const out = new DataView(digest.buffer);
    out.setUint32(0, a0 >>> 0, true);
    out.setUint32(4, b0 >>> 0, true);
    out.setUint32(8, c0 >>> 0, true);
    out.setUint32(12, d0 >>> 0, true);

    return digest;
}

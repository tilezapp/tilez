import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64 } from '../src/base64.ts';

describe('base64', () => {
    it('encodes a known vector', () => {
        expect(bytesToBase64(new Uint8Array([0, 255, 16, 128, 1]))).toBe('AP8QgAE=');
        expect([...base64ToBytes('AP8QgAE=')]).toEqual([0, 255, 16, 128, 1]);
    });

    it('round-trips every byte value across the chunk boundary', () => {
        const bytes = new Uint8Array(0x8000 * 2 + 5).map((_, i) => i % 256);
        expect([...base64ToBytes(bytesToBase64(bytes))]).toEqual([...bytes]);
    });

    it('handles an empty input', () => {
        expect(bytesToBase64(new Uint8Array())).toBe('');
        expect(base64ToBytes('').length).toBe(0);
    });
});

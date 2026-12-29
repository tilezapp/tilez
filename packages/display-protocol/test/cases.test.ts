import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePictureFrame, decodeQoi, encodeMessage, encodePictureFrame, encodeQoi, parseDisplayMessage, parseHubMessage, type PictureFrame } from '../src/index.ts';

// The protocol's test cases (README.md, docs/specs/displays.md DY-31), which the firmware's tests
// run too: the messages either way, the picture frames, and QOI.

interface MessageCase {
    readonly name: string;
    readonly text: string;
    readonly ok: boolean;
    readonly message?: unknown;
}

interface PictureCase {
    readonly name: string;
    readonly frame: string;
    readonly ok: boolean;
    readonly picture?: Omit<PictureFrame, 'bytes'> & { readonly bytes: string };
}

interface QoiCase {
    readonly name: string;
    readonly width: number;
    readonly height: number;
    readonly rgb: string;
    readonly qoi: string;
}

const casesOf = <T,>(file: string) : readonly T[] => JSON.parse(readFileSync(new URL(`../cases/${file}`, import.meta.url), 'utf8')) as T[];
const bytesOf = (hex: string) : Uint8Array => Uint8Array.from(Buffer.from(hex, 'hex'));
const hexOf = (bytes: Uint8Array) : string => Buffer.from(bytes).toString('hex');

describe('the display\'s messages, as the hub reads them', () => {
    for (const each of casesOf<MessageCase>('display-messages.json')) {
        it(each.name, () => {
            const parsed = parseDisplayMessage(each.text);

            expect(parsed.ok).toBe(each.ok);

            if (parsed.ok) {
                expect(parsed.message).toEqual(each.message);
                // What the display sends is read the same once written again.
                expect(parseDisplayMessage(encodeMessage(parsed.message))).toEqual(parsed);
            }
        });
    }
});

describe('the hub\'s messages, as a display reads them', () => {
    for (const each of casesOf<MessageCase>('hub-messages.json')) {
        it(each.name, () => {
            const parsed = parseHubMessage(each.text);

            expect(parsed.ok).toBe(each.ok);

            if (parsed.ok) {
                expect(parsed.message).toEqual(each.message);
                expect(parseHubMessage(encodeMessage(parsed.message))).toEqual(parsed);
            }
        });
    }
});

describe('the picture frames', () => {
    for (const each of casesOf<PictureCase>('pictures.json')) {
        it(each.name, () => {
            const decoded = decodePictureFrame(bytesOf(each.frame));

            expect(decoded.ok).toBe(each.ok);

            if (decoded.ok && each.picture) {
                const picture = { ...each.picture, bytes: bytesOf(each.picture.bytes) };

                expect({ ...decoded.message, bytes: hexOf(decoded.message.bytes) }).toEqual(each.picture);
                expect(hexOf(encodePictureFrame(picture))).toBe(each.frame);
            }
        });
    }
});

describe('QOI', () => {
    for (const each of casesOf<QoiCase>('qoi.json')) {
        it(each.name, () => {
            const image = { width: each.width, height: each.height, rgb: bytesOf(each.rgb) };

            expect(hexOf(encodeQoi(image))).toBe(each.qoi);
            expect(decodeQoi(bytesOf(each.qoi))).toEqual(image);
        });
    }
});

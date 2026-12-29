import type { Parsed, PictureFormat } from './messages.ts';

// A picture from the hub to a display (README.md): one WebSocket binary frame, a header of 16 bytes,
// little-endian, then the picture's bytes.
//   0   u8   kind: 1, a picture (other kinds are kept for later)
//   1   u8   format: 3 QOI, 4 JPEG (the firmware's numbers; 1 and 2 were raw RGB565 and PNG)
//   2   u16  x, 4 u16 y: where its top left goes, in the display's pixels
//   6   u16  width, 8 u16 height
//   10  u16  0, kept for later
//   12  u32  id: the display says `drawn` with it once the picture is on the screen
//   16       the picture's bytes

export const PICTURE_HEADER_SIZE = 16;

const PICTURE_KIND = 1;
const MAX_SIDE = 0xffff;
const MAX_ID = 0xffffffff;
const FORMAT_CODES: Readonly<Record<PictureFormat, number>> = { qoi: 3, jpeg: 4 };

/** A picture to draw at its place: QOI, or a JPEG (JFIF, full range, its width a multiple of 8). */
export interface PictureFrame {
    readonly format: PictureFormat;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly id: number;
    readonly bytes: Uint8Array;
}

/** The binary frame of a picture. Throws for a place, size or id that does not fit its header. */
export function encodePictureFrame(picture: PictureFrame) : Uint8Array {
    const { format, x, y, width, height, id, bytes } = picture;
    const sides = [x, y, width, height];

    if (sides.some((side) => !Number.isInteger(side) || side < 0 || side > MAX_SIDE) || !Number.isInteger(id) || id < 0 || id > MAX_ID) {
        throw new Error(`a picture's place, size or id does not fit its header: ${JSON.stringify({ x, y, width, height, id })}`);
    }

    const frame = new Uint8Array(PICTURE_HEADER_SIZE + bytes.length);
    const view = new DataView(frame.buffer);

    view.setUint8(0, PICTURE_KIND);
    view.setUint8(1, FORMAT_CODES[format]);
    view.setUint16(2, x, true);
    view.setUint16(4, y, true);
    view.setUint16(6, width, true);
    view.setUint16(8, height, true);
    view.setUint32(12, id, true);
    frame.set(bytes, PICTURE_HEADER_SIZE);

    return frame;
}

/** A picture, as a display reads its frame; a frame of another kind or format is dropped. */
export function decodePictureFrame(frame: Uint8Array) : Parsed<PictureFrame> {
    if (frame.length <= PICTURE_HEADER_SIZE) {
        return { ok: false, reason: 'shorter than a picture\'s header and its bytes' };
    }

    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const kind = view.getUint8(0);
    const format = (Object.keys(FORMAT_CODES) as PictureFormat[]).find((each) => FORMAT_CODES[each] === view.getUint8(1));

    if (kind !== PICTURE_KIND || format === undefined) {
        return { ok: false, reason: `kind ${kind} or format ${view.getUint8(1)} is not known` };
    }

    return {
        ok: true,
        message: {
            format,
            x: view.getUint16(2, true),
            y: view.getUint16(4, true),
            width: view.getUint16(6, true),
            height: view.getUint16(8, true),
            id: view.getUint32(12, true),
            bytes: frame.subarray(PICTURE_HEADER_SIZE),
        },
    };
}

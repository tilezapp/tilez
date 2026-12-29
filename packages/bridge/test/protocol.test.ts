import { describe, expect, it } from 'vitest';
import {
    FRAME_HEADER_BYTES,
    FrameError,
    FrameType,
    MAX_PAYLOAD_BYTES,
    decodeFrame,
    encodeFrame,
} from '../src/protocol.ts';

describe('frame protocol', () => {
    it('round-trips a frame', () => {
        const payload = new Uint8Array([1, 2, 3, 250]);
        const bytes = encodeFrame({ type: FrameType.Data, channelId: 0xdead_beef, payload });
        expect(bytes.length).toBe(FRAME_HEADER_BYTES + 4);
        const frame = decodeFrame(bytes);
        expect(frame.type).toBe(FrameType.Data);
        expect(frame.channelId).toBe(0xdead_beef);
        expect([...frame.payload]).toEqual([1, 2, 3, 250]);
    });

    it('round-trips an empty payload', () => {
        const frame = decodeFrame(encodeFrame({ type: FrameType.Close, channelId: 7, payload: new Uint8Array() }));
        expect(frame.payload.length).toBe(0);
    });

    it('decodes a frame that is a view into a larger buffer', () => {
        const inner = encodeFrame({ type: FrameType.Event, channelId: 1, payload: new Uint8Array([9]) });
        const outer = new Uint8Array(inner.length + 6);
        outer.set(inner, 3);
        const frame = decodeFrame(outer.subarray(3, 3 + inner.length));
        expect([...frame.payload]).toEqual([9]);
    });

    it('rejects truncated and inconsistent frames', () => {
        expect(() => decodeFrame(new Uint8Array(4))).toThrow(FrameError);
        const good = encodeFrame({ type: FrameType.Data, channelId: 1, payload: new Uint8Array(4) });
        expect(() => decodeFrame(good.subarray(0, good.length - 1))).toThrow(FrameError);
        const extra = new Uint8Array(good.length + 1);
        extra.set(good);
        expect(() => decodeFrame(extra)).toThrow(FrameError);
    });

    it('rejects unknown types and oversized payloads', () => {
        const bad = encodeFrame({ type: FrameType.Data, channelId: 1, payload: new Uint8Array() });
        bad[0] = 99;
        expect(() => decodeFrame(bad)).toThrow(FrameError);

        const big = new Uint8Array(FRAME_HEADER_BYTES);
        const view = new DataView(big.buffer);
        view.setUint8(0, FrameType.Data);
        view.setUint32(5, MAX_PAYLOAD_BYTES + 1);
        expect(() => decodeFrame(big)).toThrow(FrameError);

        expect(() =>
            encodeFrame({ type: FrameType.Data, channelId: -1, payload: new Uint8Array() }),
        ).toThrow(FrameError);
    });
});

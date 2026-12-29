import { describe, expect, it, vi } from 'vitest';
import type { Fmp4Segment } from '../../src/mse/fmp4_muxer.ts';
import { LiveBuffer, type PlaybackLike, type SourceBufferLike } from '../../src/mse/live_buffer.ts';

/** Records what is done to it; the test says what is buffered and when an operation ends. */
class FakeSourceBuffer implements SourceBufferLike {
    updating = false;
    ranges: [number, number][] = [];
    readonly calls: string[] = [];
    /** Errors that the next appends throw, in order. */
    readonly appendErrors: Error[] = [];
    buffer: LiveBuffer | null = null;

    get buffered() : TimeRanges {
        const ranges = this.ranges;

        return {
            length: ranges.length,
            start: (index: number) => ranges[index]![0],
            end: (index: number) => ranges[index]![1],
        };
    }

    appendBuffer(data: Uint8Array<ArrayBuffer>) : void {
        const error = this.appendErrors.shift();
        if (error) {
            throw error;
        }

        this.calls.push(`append ${data[0]}`);
        this.updating = true;
    }

    remove(start: number, end: number) : void {
        this.calls.push(`remove ${start.toFixed(3)}-${end.toFixed(3)}`);
        this.updating = true;
    }

    changeType(type: string) : void {
        this.calls.push(`changeType ${type}`);
    }

    /** The operation ends: `updateend`. */
    finish() : void {
        this.updating = false;
        this.buffer?.updated();
    }
}

function playback(currentTime = 0) : PlaybackLike {
    return {
        currentTime,
        playbackRate: 1,
        paused: false,
        play: async () => {},
    };
}

const init = (id: number, mimeType = 'video/mp4; codecs="avc1.4d401f"') : Fmp4Segment => ({
    type: 'init',
    bytes: new Uint8Array([id]),
    mimeType,
    stream: { width: 1024, height: 576, codec: 'avc1.4d401f' },
});

/** A segment of one picture (its id is its first byte), `duration` seconds long from `time`. */
const picture = (id: number, time: number, key = false, duration = 0.04) : Fmp4Segment => ({
    type: 'media',
    bytes: new Uint8Array([id]),
    samples: [{ time, duration, key, receivedAt: undefined }],
});

function setup(position = 0, options: ConstructorParameters<typeof LiveBuffer>[1] = {}) {
    const sourceBuffer = new FakeSourceBuffer();
    const media = playback(position);
    const buffer = new LiveBuffer(media, options);
    sourceBuffer.buffer = buffer;

    return { sourceBuffer, media, buffer };
}

describe('LiveBuffer', () => {
    it('appends one segment at a time, from when the SourceBuffer is there', () => {
        const { sourceBuffer, buffer } = setup();
        buffer.append(init(1));
        buffer.append(picture(2, 0, true));
        buffer.append(picture(3, 0.04));
        expect(buffer.attached).toBe(false);
        expect(buffer.queuedSamples).toBe(2);
        expect(buffer.queuedSeconds).toBeCloseTo(0.08);

        buffer.attach(sourceBuffer, 'video/mp4; codecs="avc1.4d401f"');
        expect(sourceBuffer.calls).toEqual(['append 1']);
        buffer.append(picture(4, 0.08)); // still busy
        expect(sourceBuffer.calls).toEqual(['append 1']);

        sourceBuffer.finish();
        sourceBuffer.finish();
        sourceBuffer.finish();
        sourceBuffer.finish(); // nothing left
        expect(sourceBuffer.calls).toEqual(['append 1', 'append 2', 'append 3', 'append 4']);
        expect(buffer.queuedSamples).toBe(0);
        expect(buffer.stats()).toMatchObject({ appendedSamples: 3, appendErrors: 0 });
    });

    it('changes the type for an initialisation segment of another codec string', () => {
        const { sourceBuffer, buffer } = setup();
        buffer.attach(sourceBuffer, 'video/mp4; codecs="avc1.4d401f"');
        buffer.append(init(1));
        sourceBuffer.finish();
        buffer.append(init(2, 'video/mp4; codecs="avc1.640028"'));
        expect(sourceBuffer.calls).toEqual(['append 1', 'changeType video/mp4; codecs="avc1.640028"', 'append 2']);
    });

    it('jumps ahead when playback is more than a second behind, and speeds up a little when it is half a second behind', () => {
        const { sourceBuffer, buffer, media } = setup(0, { log: () => {} });
        buffer.attach(sourceBuffer, 'video/mp4');

        sourceBuffer.ranges = [[0, 0.4]];
        buffer.append(picture(1, 0, true));
        expect(media.currentTime).toBe(0);
        expect(media.playbackRate).toBe(1);

        sourceBuffer.ranges = [[0, 0.7]];
        sourceBuffer.finish();
        expect(buffer.lagS).toBeCloseTo(0.7);
        expect(media.playbackRate).toBe(1.1);

        // Faster until it is back within 0.3 s.
        media.currentTime = 0.3;
        sourceBuffer.finish();
        expect(media.playbackRate).toBe(1.1);
        media.currentTime = 0.45;
        sourceBuffer.finish();
        expect(media.playbackRate).toBe(1);

        sourceBuffer.ranges = [[0, 2.5]];
        sourceBuffer.finish();
        expect(media.currentTime).toBeCloseTo(2.2);
        expect(media.playbackRate).toBe(1);
        expect(buffer.stats().jumps).toBe(1);
    });

    it('jumps to the last buffered range when playback is before it (a hole)', () => {
        const { sourceBuffer, buffer, media } = setup(1);
        buffer.attach(sourceBuffer, 'video/mp4');
        sourceBuffer.ranges = [[0, 1.2], [2, 2.2]];
        buffer.append(picture(1, 2, true));
        expect(media.currentTime).toBe(2);
        expect(buffer.stats().jumps).toBe(1);
    });

    it('removes what is more than 3 s behind, up to a key picture, and waits for the removal', () => {
        const { sourceBuffer, buffer, media } = setup();
        buffer.attach(sourceBuffer, 'video/mp4');
        for (const [id, time] of [[1, 0], [2, 2], [3, 4], [4, 6]] as const) {
            buffer.append(picture(id, time, true));
            sourceBuffer.finish();
        }
        expect(sourceBuffer.calls).toEqual(['append 1', 'append 2', 'append 3', 'append 4']);

        // At 6.5 s, 3.5 s is the limit: the key picture at 2 s is the last before it.
        sourceBuffer.ranges = [[0, 6.6]];
        media.currentTime = 6.5;
        buffer.append(picture(5, 6.04));
        expect(sourceBuffer.calls.slice(4)).toEqual(['remove 0.000-1.999']);
        expect(buffer.queuedSamples).toBe(1); // appended once the removal is done

        sourceBuffer.ranges = [[2, 6.6]];
        sourceBuffer.finish();
        expect(sourceBuffer.calls.slice(5)).toEqual(['append 5']);

        // Less than a second to gain: not removed.
        media.currentTime = 6.55;
        sourceBuffer.finish();
        expect(sourceBuffer.calls).toHaveLength(6);
    });

    it('keeps the key picture of what plays, however long its group of pictures', () => {
        const { sourceBuffer, buffer, media } = setup();
        buffer.attach(sourceBuffer, 'video/mp4');
        buffer.append(picture(1, 0, true));
        sourceBuffer.finish();
        sourceBuffer.ranges = [[0, 10]];
        media.currentTime = 9.8;
        buffer.append(picture(2, 9.96)); // a 10 s group of pictures: nothing can go
        expect(sourceBuffer.calls).toEqual(['append 1', 'append 2']);
    });

    it('makes room when the SourceBuffer is full and tries again', () => {
        const { sourceBuffer, buffer, media } = setup(0, { log: () => {} });
        buffer.attach(sourceBuffer, 'video/mp4');
        buffer.append(picture(1, 0, true));
        sourceBuffer.finish();
        buffer.append(picture(2, 1, true));
        sourceBuffer.finish();

        sourceBuffer.ranges = [[0, 1.5]];
        media.currentTime = 1.2;
        sourceBuffer.appendErrors.push(new DOMException('full', 'QuotaExceededError'));
        buffer.append(picture(3, 1.5));
        expect(sourceBuffer.calls.slice(2)).toEqual(['remove 0.000-0.999']);
        expect(buffer.stats().evictions).toBe(1);

        sourceBuffer.ranges = [[1, 1.5]];
        sourceBuffer.finish();
        expect(sourceBuffer.calls.slice(3)).toEqual(['append 3']);
    });

    it('drops what is queued when a segment cannot go in, and says so', () => {
        const onLost = vi.fn();
        const { sourceBuffer, buffer } = setup(0, { onLost });
        buffer.attach(sourceBuffer, 'video/mp4');
        sourceBuffer.ranges = [[0, 0.04]];
        buffer.append(picture(1, 0, true));
        buffer.append(picture(2, 0.04));
        buffer.append(picture(3, 0.08));

        // Full, with nothing played to remove.
        sourceBuffer.appendErrors.push(new DOMException('full', 'QuotaExceededError'));
        sourceBuffer.finish();
        expect(onLost).toHaveBeenCalledOnce();
        expect(buffer.queuedSamples).toBe(0);
        expect(buffer.stats()).toMatchObject({ appendErrors: 1, lastError: 'cannot append a segment (QuotaExceededError: full)' });

        sourceBuffer.finish();
        expect(sourceBuffer.calls).toEqual(['append 1']);
    });

    it('starts playback when it is paused, and not again while a start is under way', () => {
        const sourceBuffer = new FakeSourceBuffer();
        let plays = 0;
        const paused: PlaybackLike = {
            currentTime: 0,
            playbackRate: 1,
            paused: true,
            play: () => {
                plays++;

                return new Promise(() => {}); // never settles: still starting
            },
        };
        const buffer = new LiveBuffer(paused);
        sourceBuffer.buffer = buffer;
        buffer.attach(sourceBuffer, 'video/mp4');
        buffer.append(picture(1, 0, true)); // nothing buffered yet: nothing to play
        expect(plays).toBe(0);

        sourceBuffer.ranges = [[0, 0.04]];
        sourceBuffer.finish();
        buffer.append(picture(2, 0.04));
        sourceBuffer.finish();
        expect(plays).toBe(1);
    });

    it('does nothing once closed', () => {
        const { sourceBuffer, buffer } = setup();
        buffer.attach(sourceBuffer, 'video/mp4');
        buffer.close();
        buffer.append(picture(1, 0, true));
        sourceBuffer.finish();
        expect(sourceBuffer.calls).toEqual([]);
        expect(buffer.lagS).toBe(0);
    });
});

import { monotonicNow } from '@tilez/util';
import type { Fmp4Segment } from './fmp4_muxer.ts';

// The SourceBuffer of a live stream, kept short and close to live: segments are appended one at
// a time, playback jumps forward when it falls behind, and what was played is removed.

/** What is used of a SourceBuffer; a SourceBuffer is one. */
export interface SourceBufferLike {
    readonly updating: boolean;
    readonly buffered: TimeRanges;
    appendBuffer(data: Uint8Array<ArrayBuffer>) : void;
    remove(start: number, end: number) : void;
    changeType?(type: string) : void;
}

/** What is used of the media element; an HTMLVideoElement is one. */
export interface PlaybackLike {
    currentTime: number;
    playbackRate: number;
    readonly paused: boolean;
    play() : Promise<void>;
}

export interface LiveBufferOptions {
    /** How far behind the newest data playback is put when it jumps. Default 0.3 s. */
    targetLagS?: number;
    /** Further behind than this, playback jumps forward. Default 1 s. */
    jumpLagS?: number;
    /** Further behind than this (but not far enough to jump), playback runs a little faster. Default 0.5 s. */
    speedUpLagS?: number;
    /** What is kept behind the playback position, at least. Default 3 s. */
    keepBehindS?: number;
    /** A segment that cannot be appended: what depends on it must not be appended either. */
    onLost?: (reason: string) => void;
    log?: (message: string) => void;
}

export interface LiveBufferStats {
    /** Times playback jumped forward to get back to live. */
    jumps: number;
    /** Times old data was removed to make room after the SourceBuffer was full. */
    evictions: number;
    /** Segments that could not be appended. */
    appendErrors: number;
    lastError: string | null;
    /** Pictures appended. */
    appendedSamples: number;
}

const SPEED_UP_RATE = 1.1;
/** Removing less than this behind the playback position is not worth an operation. */
const MIN_TRIM_S = 1;
/** Removal ends this far before a key picture, so that the key picture itself stays whatever the rounding. */
const BEFORE_KEY_S = 0.001;
/** A refused `play()` (autoplay policy, a hidden page) is tried again after this long. */
const PLAY_RETRY_MS = 1000;

const errorText = (error: unknown) : string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));
const isQuotaExceeded = (error: unknown) : boolean => typeof error === 'object' && error !== null && 'name' in error && error.name === 'QuotaExceededError';

/**
 * Feeds segments to a SourceBuffer, one `appendBuffer` at a time, and keeps a live stream live.
 * The owner calls `updated` on every `updateend` of the SourceBuffer.
 *
 * - Behind the newest data by more than `jumpLagS` (or before the last buffered range, after a
 *   hole): playback jumps to `targetLagS` before its end. Between `speedUpLagS` and that, it runs
 *   at 1.1 times the speed until it is back within `targetLagS`.
 * - What is more than `keepBehindS` behind the playback position is removed, up to a key picture:
 *   removing a picture removes everything that depends on it up to the next key picture, which
 *   could be what is playing.
 * - A full SourceBuffer (`QuotaExceededError`): everything before the key picture of what is
 *   playing is removed and the append tried again; when there is nothing to remove, the segment
 *   is dropped and `onLost` called.
 */
export class LiveBuffer {
    readonly #playback: PlaybackLike;
    readonly #targetLagS: number;
    readonly #jumpLagS: number;
    readonly #speedUpLagS: number;
    readonly #keepBehindS: number;
    readonly #onLost: (reason: string) => void;
    readonly #log: (message: string) => void;
    readonly #queue: Fmp4Segment[] = [];
    /** Start times of the key pictures appended and not yet removed, oldest first. */
    #keyTimes: number[] = [];
    #sourceBuffer: SourceBufferLike | null = null;
    #mimeType: string | null = null;
    #closed = false;
    #retryAfterEviction = false;
    #playRequested = false;
    #nextPlayAttempt = 0;
    readonly #stats: LiveBufferStats = { jumps: 0, evictions: 0, appendErrors: 0, lastError: null, appendedSamples: 0 };

    constructor(playback: PlaybackLike, options: LiveBufferOptions = {}) {
        this.#playback = playback;
        this.#targetLagS = options.targetLagS ?? 0.3;
        this.#jumpLagS = options.jumpLagS ?? 1;
        this.#speedUpLagS = options.speedUpLagS ?? 0.5;
        this.#keepBehindS = options.keepBehindS ?? 3;
        this.#onLost = options.onLost ?? (() => {});
        this.#log = options.log ?? (() => {});
    }

    /** The SourceBuffer, once it exists; it was created for `mimeType`. Segments queued until then go in now. */
    attach(sourceBuffer: SourceBufferLike, mimeType: string) : void {
        this.#sourceBuffer = sourceBuffer;
        this.#mimeType = mimeType;
        this.#pump();
    }

    get attached() : boolean {
        return this.#sourceBuffer !== null;
    }

    append(segment: Fmp4Segment) : void {
        if (this.#closed) {
            return;
        }

        this.#queue.push(segment);
        this.#pump();
    }

    /** Seconds of pictures waiting to be appended. */
    get queuedSeconds() : number {
        return this.#queue.reduce((sum, segment) => sum + (segment.type === 'media' ? segment.samples.reduce((total, sample) => total + sample.duration, 0) : 0), 0);
    }

    get queuedSamples() : number {
        return this.#queue.reduce((sum, segment) => sum + (segment.type === 'media' ? segment.samples.length : 0), 0);
    }

    /** Seconds between the playback position and the end of the buffered data; 0 without data. */
    get lagS() : number {
        const ranges = this.#buffered();
        if (!ranges || ranges.length === 0) {
            return 0;
        }

        return Math.max(0, ranges.end(ranges.length - 1) - this.#playback.currentTime);
    }

    stats() : LiveBufferStats {
        return { ...this.#stats };
    }

    /** Call on every `updateend` of the SourceBuffer. */
    updated() : void {
        if (this.#closed) {
            return;
        }

        this.#pump();
    }

    /** Nothing more is appended or removed. */
    close() : void {
        this.#closed = true;
        this.#queue.length = 0;
        this.#sourceBuffer = null;
    }

    #pump() : void {
        const sourceBuffer = this.#sourceBuffer;
        if (this.#closed || !sourceBuffer || sourceBuffer.updating) {
            return;
        }

        // Keeping up comes first; a removal makes the SourceBuffer busy until its `updateend`.
        if (this.#maintain(sourceBuffer)) {
            return;
        }

        const segment = this.#queue[0];
        if (!segment) {
            return;
        }

        try {
            if (segment.type === 'init' && segment.mimeType !== this.#mimeType) {
                // A new profile or level; the same codec otherwise, so an engine without `changeType` may still cope.
                sourceBuffer.changeType?.(segment.mimeType);
                this.#mimeType = segment.mimeType;
            }
            sourceBuffer.appendBuffer(segment.bytes);
        } catch (error) {
            if (isQuotaExceeded(error) && !this.#retryAfterEviction && this.#evict(sourceBuffer)) {
                this.#retryAfterEviction = true;

                return;
            }

            this.#retryAfterEviction = false;
            this.#lose(`cannot append a segment (${errorText(error)})`);

            return;
        }

        this.#retryAfterEviction = false;
        this.#queue.shift();
        if (segment.type === 'media') {
            this.#stats.appendedSamples += segment.samples.length;
            for (const sample of segment.samples) {
                if (sample.key) {
                    this.#keyTimes.push(sample.time);
                }
            }
        }
    }

    /** Jumps, playback rate, trimming. True when a removal was started. */
    #maintain(sourceBuffer: SourceBufferLike) : boolean {
        const ranges = this.#buffered();
        if (!ranges || ranges.length === 0) {
            return false;
        }

        const last = ranges.length - 1;
        const start = ranges.start(last);
        const end = ranges.end(last);
        const position = this.#playback.currentTime;
        const lag = end - position;

        if (position < start || lag > this.#jumpLagS) {
            this.#stats.jumps++;
            this.#log(`video: ${lag.toFixed(2)} s behind live, jumping ahead`);
            this.#playback.currentTime = Math.max(start, end - this.#targetLagS);
            this.#setRate(1);
        } else if (lag > this.#speedUpLagS) {
            this.#setRate(SPEED_UP_RATE);
        } else if (lag <= this.#targetLagS) {
            this.#setRate(1);
        }

        this.#resumePlayback();

        return this.#trim(sourceBuffer, ranges.start(0), this.#playback.currentTime - this.#keepBehindS);
    }

    /** Removes what is before the last key picture at or before `before`. True when a removal was started. */
    #trim(sourceBuffer: SourceBufferLike, bufferedStart: number, before: number) : boolean {
        let cut: number | undefined;
        for (const time of this.#keyTimes) {
            if (time > before) {
                break;
            }
            cut = time;
        }

        if (cut === undefined || cut - bufferedStart < MIN_TRIM_S) {
            return false;
        }

        const keyCut = cut;
        this.#keyTimes = this.#keyTimes.filter((time) => time >= keyCut);
        try {
            sourceBuffer.remove(bufferedStart, keyCut - BEFORE_KEY_S);
        } catch (error) {
            this.#stats.lastError = `cannot remove old data (${errorText(error)})`;
            this.#log(`video: ${this.#stats.lastError}`);

            return false;
        }

        return true;
    }

    /** Makes room after `QuotaExceededError`. True when a removal was started. */
    #evict(sourceBuffer: SourceBufferLike) : boolean {
        const ranges = this.#buffered();
        if (!ranges || ranges.length === 0) {
            return false;
        }

        let cut: number | undefined;
        for (const time of this.#keyTimes) {
            if (time > this.#playback.currentTime) {
                break;
            }
            cut = time;
        }

        const start = ranges.start(0);
        if (cut === undefined || cut - BEFORE_KEY_S <= start) {
            return false;
        }

        const keyCut = cut;
        this.#keyTimes = this.#keyTimes.filter((time) => time >= keyCut);
        try {
            sourceBuffer.remove(start, keyCut - BEFORE_KEY_S);
        } catch (error) {
            this.#stats.lastError = `cannot remove old data (${errorText(error)})`;

            return false;
        }

        this.#stats.evictions++;
        this.#log('video: the media buffer is full, removed what was played');

        return true;
    }

    /**
     * The head segment cannot go in, and neither can the pictures that depend on it: everything
     * queued is dropped. The owner starts again at a key picture, with its parameter sets.
     */
    #lose(reason: string) : void {
        this.#stats.appendErrors++;
        this.#stats.lastError = reason;
        this.#log(`video: ${reason}`);
        this.#queue.length = 0;
        this.#onLost(reason);
    }

    #setRate(rate: number) : void {
        if (this.#playback.playbackRate !== rate) {
            this.#playback.playbackRate = rate;
        }
    }

    #resumePlayback() : void {
        if (!this.#playback.paused || this.#playRequested || monotonicNow() < this.#nextPlayAttempt) {
            return;
        }

        void this.#play();
    }

    async #play() : Promise<void> {
        this.#playRequested = true;
        try {
            await this.#playback.play();
        } catch (error) {
            // Not allowed (yet), or interrupted by a jump: tried again on a later append.
            this.#nextPlayAttempt = monotonicNow() + PLAY_RETRY_MS;
            this.#stats.lastError = `cannot play (${errorText(error)})`;
        } finally {
            this.#playRequested = false;
        }
    }

    #buffered() : TimeRanges | null {
        try {
            return this.#sourceBuffer?.buffered ?? null;
        } catch {
            // `buffered` throws once the SourceBuffer has left its MediaSource: nothing is buffered then.
            return null;
        }
    }
}

import { wallNow } from '@tilez/util';
import type { AccessUnit } from '../codec/video_codec.ts';
import { Depacketizer } from '../rtsp/depacketizer.ts';
import { parseRtpPacket } from '../rtsp/rtp.ts';
import type { DecoderStats } from '../webcodecs/webcodecs_decoder.ts';
import type { PipelineStats, PipelineTrack } from '../webcodecs/webcodecs_pipeline.ts';
import { Fmp4Muxer, type Fmp4Segment } from './fmp4_muxer.ts';
import { LiveBuffer } from './live_buffer.ts';

// Playback through Media Source Extensions, for a page without WebCodecs' `VideoDecoder` (a page
// that is not a secure context: a hub at a plain-http address). Access units are muxed into
// fragmented MP4 and played by a hidden <video>, whose pictures are painted onto the canvas as
// in the other modes. Main thread only: MSE in Workers is not widely available.

interface MediaSourceConstructor {
    new () : MediaSource;
    isTypeSupported(type: string) : boolean;
}

/** The MediaSource of the engine: `ManagedMediaSource` is the one of Safari on the iPhone. */
export interface MediaSourceKind {
    name: 'MediaSource' | 'ManagedMediaSource';
    create: MediaSourceConstructor;
}

export function availableMediaSource() : MediaSourceKind | null {
    const scope = globalThis as { MediaSource?: unknown; ManagedMediaSource?: unknown };
    if (typeof scope.MediaSource === 'function') {
        return { name: 'MediaSource', create: scope.MediaSource as MediaSourceConstructor };
    }
    if (typeof scope.ManagedMediaSource === 'function') {
        return { name: 'ManagedMediaSource', create: scope.ManagedMediaSource as MediaSourceConstructor };
    }

    return null;
}

/** More than this many seconds waiting to be appended means the SourceBuffer is behind. */
const MAX_QUEUED_S = 1;
/** Media element failures in one session after which it is not opened again (the watchdog reconnects). */
const MAX_REOPENS = 5;
/** Pictures appended and not yet shown, kept for their arrival times. */
const MAX_PENDING = 500;
const HAVE_CURRENT_DATA = 2;

/** One MediaSource on the video element; replaced when the element fails. */
interface Media {
    mediaSource: MediaSource;
    url: string;
    buffer: LiveBuffer;
    sourceBuffer: SourceBuffer | null;
    /** The type of the first initialisation segment, for the SourceBuffer. */
    mimeType: string | null;
    unplayable: boolean;
}

interface Session {
    payloadType: number;
    depacketizer: Depacketizer;
    muxer: Fmp4Muxer;
    media: Media;
    waitForKey: boolean;
    reopens: number;
}

interface Counters {
    displayWidth: number;
    displayHeight: number;
    firstFrameTime: number | null;
    latencyMaxMs: number | null;
    droppedAccessUnits: number;
    skipsToKeyFrame: number;
    decoderErrors: number;
    lastError: string | null;
}

const freshCounters = () : Counters => ({
    displayWidth: 0,
    displayHeight: 0,
    firstFrameTime: null,
    latencyMaxMs: null,
    droppedAccessUnits: 0,
    skipsToKeyFrame: 0,
    decoderErrors: 0,
    lastError: null,
});

type PaintHandle ={ kind: 'video-frame'; id: number } | { kind: 'animation-frame'; id: number };

const errorText = (error: unknown) : string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

/**
 * RTP packets (or whole access units) in, pictures on a canvas out, through MSE. One session per
 * `start`, each with a fresh MediaSource; the canvas keeps the last picture after `end`.
 */
export class MsePipeline {
    readonly #canvas: HTMLCanvasElement;
    readonly #log: (message: string) => void;
    readonly #mediaSource: MediaSourceKind;
    #video: HTMLVideoElement | null = null;
    #context: CanvasRenderingContext2D | null = null;
    #session: Session | null = null;
    #last: PipelineStats | null = null;
    #paintHandle: PaintHandle | null = null;
    #lastPaintedTime = -1;
    /** Units the depacketiser finished during one `push`. */
    #incoming: AccessUnit[] = [];
    /** Pictures appended, by time on the timeline, for their arrival times when they are shown. */
    #pending: { time: number; receivedAt: number | undefined }[] = [];
    #outputs: { time: number; latency: number | null }[] = [];
    #config: DecoderStats['config'] = null;
    /** Of the media elements' loads that the session replaced. */
    #before = { frames: 0, dropped: 0, jumps: 0 };
    #paintedFrames = 0;
    #counters = freshCounters();

    constructor(canvas: HTMLCanvasElement, log: (message: string) => void = () => {}, mediaSource: MediaSourceKind | null = availableMediaSource()) {
        if (!mediaSource) {
            throw new Error('MediaSource is not available in this engine');
        }

        this.#canvas = canvas;
        this.#log = log;
        this.#mediaSource = mediaSource;
    }

    start(track: PipelineTrack) : void {
        this.end();
        this.#last = null;
        this.#config = null;
        this.#before = { frames: 0, dropped: 0, jumps: 0 };
        this.#paintedFrames = 0;
        this.#outputs = [];
        this.#counters = freshCounters();

        const video = (this.#video ??= this.#createVideo());
        const depacketizer = new Depacketizer({
            codec: track.codec,
            parameterSets: track.parameterSets,
            onAccessUnit: (unit) => this.#incoming.push(unit),
        });
        this.#session = {
            payloadType: track.payloadType,
            depacketizer,
            muxer: new Fmp4Muxer(track.codec, track.clockRate),
            media: this.#open(video),
            waitForKey: true,
            reopens: 0,
        };
        this.#startPainting(video);
    }

    /** RTP packets as received, and when they arrived (`wallNow()`). */
    push(packets: readonly Uint8Array[], receivedAt: number) : void {
        const session = this.#session;
        if (!session) {
            return;
        }

        for (const bytes of packets) {
            const packet = parseRtpPacket(bytes);
            if (packet && packet.payloadType === session.payloadType) {
                session.depacketizer.push(packet, receivedAt);
            }
        }

        const units = this.#incoming;
        this.#incoming = [];
        this.#accept(units);
    }

    /** Access units already whole (HLS). */
    pushUnits(units: readonly AccessUnit[]) : void {
        this.#accept(units);
    }

    /** Ends the session and releases its MediaSource; the numbers of the ended session stay readable. */
    end() : void {
        const session = this.#session;
        if (!session) {
            return;
        }

        this.#last = this.stats();
        this.#stopPainting();
        this.#release(session.media);
        this.#session = null;
        this.#incoming = [];
        this.#pending = [];
    }

    /** Ends everything and takes the video element out of the page; the canvas keeps its last picture. */
    close() : void {
        this.end();
        this.#video?.remove();
        this.#video = null;
    }

    /** Null before the first session. */
    stats() : PipelineStats | null {
        const session = this.#session;
        if (!session) {
            return this.#last;
        }

        const now = wallNow();
        this.#outputs = this.#outputs.filter((output) => now - output.time <= 1000);
        const latencies = this.#outputs.flatMap((output) => (output.latency === null ? [] : [output.latency]));
        const quality = this.#quality();
        const buffer = session.media.buffer.stats();

        return {
            depacketizer: { ...session.depacketizer.stats },
            decoder: {
                config: this.#config,
                // The engine picks the decoder and does not say which.
                acceleration: null,
                softwareFallbackReason: null,
                frameFormat: null,
                displayWidth: this.#counters.displayWidth,
                displayHeight: this.#counters.displayHeight,
                // The engine's count where it gives one: it goes on while nothing is painted (a hidden page).
                framesDecoded: this.#before.frames + (quality?.totalVideoFrames ?? this.#paintedFrames),
                firstFrameTime: this.#counters.firstFrameTime,
                fps: this.#outputs.length,
                latencyMs: latencies.length === 0 ? null : latencies.reduce((sum, value) => sum + value, 0) / latencies.length,
                latencyMaxMs: this.#counters.latencyMaxMs,
                // Pictures not appended (waiting for a key picture, the buffer behind) and those the engine dropped.
                droppedAccessUnits: this.#counters.droppedAccessUnits + this.#before.dropped + (quality?.droppedVideoFrames ?? 0),
                // Skips to a key picture and jumps of the playback position to live.
                skipsToKeyFrame: this.#counters.skipsToKeyFrame + this.#before.jumps + buffer.jumps,
                decodeQueueSize: session.media.buffer.queuedSamples,
                decoderErrors: this.#counters.decoderErrors,
                lastError: this.#counters.lastError,
            },
        };
    }

    #accept(units: readonly AccessUnit[]) : void {
        const session = this.#session;
        if (!session || units.length === 0) {
            return;
        }

        const media = session.media;
        const accepted = units.filter((unit) => this.#admit(session, unit));
        this.#counters.droppedAccessUnits += units.length - accepted.length;
        if (accepted.length === 0) {
            return;
        }

        let segments: Fmp4Segment[];
        try {
            segments = session.muxer.mux(accepted);
        } catch (error) {
            this.#fail(errorText(error));
            session.waitForKey = true;
            session.muxer.forgetParameters();

            return;
        }

        for (const segment of segments) {
            if (segment.type === 'init') {
                this.#config = { codec: segment.stream.codec, codedWidth: segment.stream.width, codedHeight: segment.stream.height, hardwareAcceleration: 'no-preference' };
                if (media.mimeType === null) {
                    media.mimeType = segment.mimeType;
                    this.#createSourceBuffer(media);
                }
            } else {
                for (const sample of segment.samples) {
                    this.#pending.push({ time: sample.time, receivedAt: sample.receivedAt });
                }
                if (this.#pending.length > MAX_PENDING) {
                    this.#pending.splice(0, this.#pending.length - MAX_PENDING);
                }
            }
            media.buffer.append(segment);
        }
    }

    /** Whether a unit goes to the muxer: from a key picture on, and not while the SourceBuffer is behind. */
    #admit(session: Session, unit: AccessUnit) : boolean {
        if (session.media.unplayable) {
            return false;
        }

        const behind = session.media.buffer.queuedSeconds > MAX_QUEUED_S;
        if (behind && !session.waitForKey) {
            // Stop feeding it; the next key picture after it has caught up starts again.
            session.waitForKey = true;
            this.#counters.skipsToKeyFrame++;
            this.#log(`video: the media buffer is behind (${session.media.buffer.queuedSeconds.toFixed(1)} s waiting), skipping to the next key picture`);
        }
        if (behind) {
            return false;
        }
        if (unit.key && unit.parameterSets) {
            session.waitForKey = false;

            return true;
        }

        return !session.waitForKey;
    }

    #open(video: HTMLVideoElement) : Media {
        const mediaSource = new this.#mediaSource.create();
        const url = URL.createObjectURL(mediaSource);
        const media: Media = {
            mediaSource,
            url,
            buffer: new LiveBuffer(video, {
                log: this.#log,
                onLost: (reason) => this.#lost(media, reason),
            }),
            sourceBuffer: null,
            mimeType: null,
            unplayable: false,
        };

        mediaSource.addEventListener('sourceopen', () => {
            URL.revokeObjectURL(url);
            if (this.#session?.media === media) {
                this.#createSourceBuffer(media);
            }
        }, { once: true });
        video.src = url;

        return media;
    }

    /** Once the MediaSource is open and the stream's type known. */
    #createSourceBuffer(media: Media) : void {
        if (media.sourceBuffer || media.mimeType === null || media.mediaSource.readyState !== 'open') {
            return;
        }

        const mimeType = media.mimeType;
        if (!this.#mediaSource.create.isTypeSupported(mimeType)) {
            media.unplayable = true;
            media.buffer.close();
            this.#fail(`the engine cannot play ${mimeType}`);

            return;
        }

        let sourceBuffer: SourceBuffer;
        try {
            sourceBuffer = media.mediaSource.addSourceBuffer(mimeType);
        } catch (error) {
            media.unplayable = true;
            media.buffer.close();
            this.#fail(`cannot create the media buffer for ${mimeType} (${errorText(error)})`);

            return;
        }

        sourceBuffer.addEventListener('updateend', () => media.buffer.updated());
        media.sourceBuffer = sourceBuffer;
        media.buffer.attach(sourceBuffer, mimeType);
    }

    /** Segments were dropped on the way: start again at a key picture, with its parameter sets. */
    #lost(media: Media, reason: string) : void {
        const session = this.#session;
        if (session?.media !== media) {
            return;
        }

        this.#fail(reason);
        session.waitForKey = true;
        session.muxer.forgetParameters();
    }

    /** The media element failed (a decode error, say): a fresh MediaSource from the next key picture. */
    #mediaFailed() : void {
        const session = this.#session;
        const video = this.#video;
        if (!session || !video || !video.error) {
            return;
        }

        this.#fail(`the media element failed (${video.error.code}${video.error.message ? `: ${video.error.message}` : ''})`);
        if (session.reopens >= MAX_REOPENS) {
            return;
        }

        session.reopens++;
        const quality = this.#quality();
        this.#before.frames += quality?.totalVideoFrames ?? 0;
        this.#before.dropped += quality?.droppedVideoFrames ?? 0;
        this.#before.jumps += session.media.buffer.stats().jumps;
        this.#stopPainting();
        this.#release(session.media);
        this.#pending = [];
        // A new MediaSource has a new timeline, from 0.
        session.muxer = new Fmp4Muxer(session.muxer.codec, session.muxer.timescale);
        session.waitForKey = true;
        session.media = this.#open(video);
        this.#startPainting(video);
    }

    #release(media: Media) : void {
        media.buffer.close();
        if (media.mediaSource.readyState === 'open' && !media.sourceBuffer?.updating) {
            try {
                media.mediaSource.endOfStream();
            } catch {
                // It is released right after; an engine that refuses to end it first loses nothing.
            }
        }
        URL.revokeObjectURL(media.url);

        const video = this.#video;
        if (video) {
            video.removeAttribute('src');
            video.load();
        }
    }

    #fail(message: string) : void {
        this.#counters.decoderErrors++;
        this.#counters.lastError = message;
        this.#log(`video: ${message}`);
    }

    #quality() : VideoPlaybackQuality | null {
        const video = this.#video;

        return video && typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
    }

    #createVideo() : HTMLVideoElement {
        const video = document.createElement('video');
        video.muted = true;
        video.defaultMuted = true;
        video.playsInline = true;
        video.setAttribute('playsinline', ''); // older WebKit reads the attribute only
        // ManagedMediaSource opens only when the element cannot be played elsewhere (AirPlay) instead.
        video.disableRemotePlayback = true;
        video.setAttribute('aria-hidden', 'true');
        // In the page and not hidden to the engine: a video outside the document, or with
        // `display: none`, may be presented only now and then, and then it is painted only now and
        // then. Too small and too transparent to be seen.
        Object.assign(video.style, {
            position: 'fixed',
            left: '0',
            top: '0',
            width: '2px',
            height: '2px',
            opacity: '0.01',
            pointerEvents: 'none',
        });
        video.addEventListener('error', () => this.#mediaFailed());
        (document.body ?? document.documentElement).append(video);

        return video;
    }

    #startPainting(video: HTMLVideoElement) : void {
        this.#stopPainting();
        this.#lastPaintedTime = -1;

        if (typeof video.requestVideoFrameCallback === 'function') {
            const step = (_now: number, metadata: VideoFrameCallbackMetadata) : void => {
                this.#paint(video, metadata.mediaTime);
                this.#paintHandle = { kind: 'video-frame', id: video.requestVideoFrameCallback(step) };
            };
            this.#paintHandle = { kind: 'video-frame', id: video.requestVideoFrameCallback(step) };

            return;
        }

        // Every display refresh, painting when the picture may have changed.
        const step = () : void => {
            if (video.readyState >= HAVE_CURRENT_DATA && video.currentTime !== this.#lastPaintedTime) {
                this.#paint(video, video.currentTime);
            }
            this.#paintHandle = { kind: 'animation-frame', id: requestAnimationFrame(step) };
        };
        this.#paintHandle = { kind: 'animation-frame', id: requestAnimationFrame(step) };
    }

    #stopPainting() : void {
        const handle = this.#paintHandle;
        this.#paintHandle = null;
        if (handle?.kind === 'video-frame') {
            this.#video?.cancelVideoFrameCallback(handle.id);
        } else if (handle?.kind === 'animation-frame') {
            cancelAnimationFrame(handle.id);
        }
    }

    /** Paints the picture being shown, at `mediaTime` on the timeline. */
    #paint(video: HTMLVideoElement, mediaTime: number) : void {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (width === 0 || height === 0) {
            return;
        }

        this.#context ??= this.#canvas.getContext('2d', { alpha: false });
        if (!this.#context) {
            if (this.#counters.lastError === null) {
                this.#fail('the canvas has no 2D context');
            }

            return;
        }

        if (this.#canvas.width !== width || this.#canvas.height !== height) {
            this.#canvas.width = width;
            this.#canvas.height = height;
        }
        try {
            this.#context.drawImage(video, 0, 0, width, height);
        } catch (error) {
            this.#counters.lastError = `cannot show the picture: ${errorText(error)}`;

            return;
        }

        const now = wallNow();
        this.#lastPaintedTime = mediaTime;
        this.#paintedFrames++;
        this.#counters.displayWidth = width;
        this.#counters.displayHeight = height;
        this.#counters.firstFrameTime ??= now;

        const latency = this.#latencyOf(mediaTime, now);
        if (latency !== null) {
            this.#counters.latencyMaxMs = Math.max(this.#counters.latencyMaxMs ?? 0, latency);
        }
        this.#outputs.push({ time: now, latency });
        while (this.#outputs.length > 0 && now - this.#outputs[0]!.time > 1000) {
            this.#outputs.shift();
        }
    }

    /** Arrival to painting of the picture at `mediaTime`; null when its arrival is not known. */
    #latencyOf(mediaTime: number, now: number) : number | null {
        // The engine's times are rounded to microseconds; half a millisecond is well within a picture.
        let index = -1;
        while (index + 1 < this.#pending.length && this.#pending[index + 1]!.time <= mediaTime + 0.0005) {
            index++;
        }
        if (index < 0) {
            return null;
        }

        const shown = this.#pending[index]!;
        this.#pending.splice(0, index + 1);

        return shown.receivedAt === undefined ? null : now - shown.receivedAt;
    }
}

import type { AccessUnit } from '../codec/video_codec.ts';
import type { PipelineStats, PipelineTrack } from '../webcodecs/webcodecs_pipeline.ts';

/** Messages from the page to the pipeline Worker of a stream. */
export type ToPipelineWorker =
    /** Sent once, first: where the pictures go. Without a canvas they are posted back as `frame`. */
    | { type: 'output'; canvas: OffscreenCanvas | null }
    /** `session` comes back with the statistics, so that late ones of an earlier session can be told apart. */
    | { type: 'start'; session: number; track: PipelineTrack }
    /** The buffers of the packets are transferred. */
    | { type: 'rtp'; packets: Uint8Array[]; receivedAt: number }
    /** Whole access units (HLS); copied, not transferred: they share buffers with what is still to come. */
    | { type: 'units'; units: AccessUnit[] }
    | { type: 'end' };

/** Messages from the pipeline Worker to the page. */
export type FromPipelineWorker =
    /** Sent once, when the Worker runs: what this engine offers inside a Worker. */
    | { type: 'ready'; videoDecoder: boolean; offscreenCanvas2d: boolean }
    /** Sent every `STATS_INTERVAL_MS` during a session and once at its end. */
    | { type: 'stats'; session: number; stats: PipelineStats }
    /** A decoded picture, transferred; the page paints and closes it. */
    | { type: 'frame'; frame: VideoFrame }
    | { type: 'log'; message: string };

export const STATS_INTERVAL_MS = 250;

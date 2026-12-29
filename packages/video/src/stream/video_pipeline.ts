import { H265_MAIN_CODEC } from '../codec/h265.ts';
import type { AccessUnit, VideoCodec } from '../codec/video_codec.ts';
import { MsePipeline, availableMediaSource, type MediaSourceKind } from '../mse/mse_pipeline.ts';
import { canvasSink } from '../webcodecs/webcodecs_decoder.ts';
import { WebCodecsPipeline, type PipelineStats, type PipelineTrack } from '../webcodecs/webcodecs_pipeline.ts';
import type { FromPipelineWorker, ToPipelineWorker } from './pipeline_protocol.ts';

/**
 * Where a stream is depacketised, decoded and painted:
 * - `worker`: all three in the stream's Worker, painting to an `OffscreenCanvas` (the design).
 * - `worker-main-paint`: decoded in the Worker, pictures sent to the page and painted there
 *   (for an engine without a 2D `OffscreenCanvas` in Workers).
 * - `main`: everything on the main thread (for an engine without `VideoDecoder` in Workers).
 * - `mse`: on the main thread, played by a hidden <video> through Media Source Extensions and
 *   painted from it, for a page without `VideoDecoder` at all (one that is not a secure context:
 *   a hub at a plain-http address).
 */
export type PipelineMode = 'worker' | 'worker-main-paint' | 'main' | 'mse';

/** The page's handle on the pipeline of one stream, wherever it runs. */
export interface VideoPipeline {
    readonly mode: PipelineMode;
    /** Why a less capable mode than the requested one is in use; null when it is the requested one. */
    readonly fallbackReason: string | null;
    start(track: PipelineTrack) : void;
    /** RTP packets and their arrival time (`wallNow()`). Takes over the packets' buffers. */
    push(packets: Uint8Array[], receivedAt: number) : void;
    /** Whole access units, for a stream that gives them so (HLS). */
    pushUnits(units: AccessUnit[]) : void;
    end() : void;
    /** The latest numbers; from a Worker they are up to `STATS_INTERVAL_MS` old. */
    stats() : PipelineStats | null;
    /** Ends everything; the canvas keeps its last picture. */
    close() : void;
    /**
     * The codecs this engine decodes in this mode, in order of preference: H.264 always, as before
     * anything was asked; H.265 where the engine says it can. Asked once.
     */
    playableCodecs() : Promise<readonly VideoCodec[]>;
}

export interface VideoPipelineOptions {
    /** `auto` (default) takes the most capable mode the engine offers. */
    mode?: PipelineMode | 'auto';
    log?: (message: string) => void;
    /** How long the Worker may take to start before the main thread is used instead. Default 5 s. */
    workerTimeoutMs?: number;
}

const ONLY_H264: readonly VideoCodec[] = ['h264'];
const H264_AND_H265: readonly VideoCodec[] = ['h264', 'h265'];

/** What WebCodecs decodes here; asked of the page's `VideoDecoder`, which a Worker's matches. */
async function webCodecsCodecs() : Promise<readonly VideoCodec[]> {
    if (typeof VideoDecoder !== 'function' || typeof VideoDecoder.isConfigSupported !== 'function') {
        return ONLY_H264;
    }

    try {
        const support = await VideoDecoder.isConfigSupported({ codec: H265_MAIN_CODEC });

        return support.supported ? H264_AND_H265 : ONLY_H264;
    } catch {
        // An engine that cannot answer is not given H.265 to decode.
        return ONLY_H264;
    }
}

/** What MSE plays here. */
function mseCodecs(mediaSource: MediaSourceKind | null) : readonly VideoCodec[] {
    return mediaSource?.create.isTypeSupported(`video/mp4; codecs="${H265_MAIN_CODEC}"`) ? H264_AND_H265 : ONLY_H264;
}

function mainPipeline(canvas: HTMLCanvasElement, log: (message: string) => void, fallbackReason: string | null) : VideoPipeline {
    const pipeline = new WebCodecsPipeline(canvasSink(canvas), log);
    let codecs: Promise<readonly VideoCodec[]> | undefined;

    return {
        mode: 'main',
        fallbackReason,
        start: (track) => pipeline.start(track),
        push: (packets, receivedAt) => pipeline.push(packets, receivedAt),
        pushUnits: (units) => pipeline.pushUnits(units),
        end: () => pipeline.end(),
        stats: () => pipeline.stats(),
        close: () => pipeline.end(),
        playableCodecs: () => (codecs ??= webCodecsCodecs()),
    };
}

function msePipeline(canvas: HTMLCanvasElement, log: (message: string) => void, fallbackReason: string | null, mediaSource?: MediaSourceKind) : VideoPipeline {
    const kind = mediaSource ?? availableMediaSource();
    const pipeline = new MsePipeline(canvas, log, kind);
    const codecs = Promise.resolve(mseCodecs(kind));

    return {
        mode: 'mse',
        fallbackReason,
        start: (track) => pipeline.start(track),
        push: (packets, receivedAt) => pipeline.push(packets, receivedAt),
        pushUnits: (units) => pipeline.pushUnits(units),
        end: () => pipeline.end(),
        stats: () => pipeline.stats(),
        close: () => pipeline.close(),
        playableCodecs: () => codecs,
    };
}

/** Why the page has no `VideoDecoder`: WebCodecs is offered to secure contexts only. */
const noVideoDecoderReason = () : string => (globalThis.isSecureContext === false ? 'not a secure page' : 'not in this engine');

/**
 * Creates the pipeline for a canvas. With a Worker mode the canvas is handed over to the Worker
 * for good (`transferControlToOffscreen`), so use a canvas that nothing else draws on. Without
 * `VideoDecoder` on the page, `auto` and the Worker modes use `mse` where there is a MediaSource.
 */
export async function createVideoPipeline(
    canvas: HTMLCanvasElement,
    options: VideoPipelineOptions = {},
) : Promise<VideoPipeline> {
    const requested = options.mode ?? 'auto';
    const log = options.log ?? (() => {});
    if (requested === 'main') {
        return mainPipeline(canvas, log, null);
    }
    if (requested === 'mse') {
        return msePipeline(canvas, log, null);
    }

    // Without `VideoDecoder` on the page none of the WebCodecs modes can decode, in a Worker either.
    const mediaSource = typeof VideoDecoder === 'function' ? null : availableMediaSource();
    if (mediaSource) {
        return msePipeline(canvas, log, `no VideoDecoder (${noVideoDecoderReason()}): ${mediaSource.name}`, mediaSource);
    }
    if (typeof Worker !== 'function') {
        return mainPipeline(canvas, log, 'no Worker in this engine');
    }

    let starting: Worker | undefined;
    let ready: Extract<FromPipelineWorker, { type: 'ready' }>;
    try {
        const created = new Worker(new URL('./pipeline_worker.ts', import.meta.url), { type: 'module' });
        starting = created;
        ready = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('the Worker did not start')), options.workerTimeoutMs ?? 5000);
            created.onmessage = (event: MessageEvent<FromPipelineWorker>) => {
                if (event.data.type !== 'ready') {
                    return;
                }

                clearTimeout(timer);
                resolve(event.data);
            };
            created.onerror = (event) => {
                clearTimeout(timer);
                reject(new Error(event.message || 'the Worker failed to load'));
            };
        });
    } catch (error) {
        starting?.terminate();

        return mainPipeline(canvas, log, error instanceof Error ? error.message : String(error));
    }
    const worker = starting;
    if (!ready.videoDecoder) {
        worker.terminate();

        return mainPipeline(canvas, log, 'no VideoDecoder in a Worker');
    }

    let mode: PipelineMode = 'worker';
    let fallbackReason: string | null = null;
    if (requested === 'worker-main-paint') {
        mode = 'worker-main-paint';
    } else if (!ready.offscreenCanvas2d) {
        fallbackReason = 'no 2D OffscreenCanvas in a Worker';
    } else if (typeof canvas.transferControlToOffscreen !== 'function') {
        fallbackReason = 'the canvas cannot be transferred';
    }
    if (fallbackReason !== null) {
        mode = 'worker-main-paint';
    }

    const post = (message: ToPipelineWorker, transfer: Transferable[] = []) : void => worker.postMessage(message, transfer);
    let latest: PipelineStats | null = null;
    let session = 0;
    let codecs: Promise<readonly VideoCodec[]> | undefined;
    let paint: ((frame: VideoFrame) => void) | null = null;
    if (mode === 'worker') {
        const offscreen = canvas.transferControlToOffscreen();
        post({ type: 'output', canvas: offscreen }, [offscreen]);
    } else {
        paint = canvasSink(canvas);
        post({ type: 'output', canvas: null });
    }

    worker.onerror = (event) => log(`video: pipeline worker error (${event.message})`);
    worker.onmessage = (event: MessageEvent<FromPipelineWorker>) => {
        const message = event.data;
        if (message.type === 'stats') {
            if (message.session === session) {
                latest = message.stats;
            }
        } else if (message.type === 'frame') {
            paint?.(message.frame);
        } else if (message.type === 'log') {
            log(message.message);
        }
    };

    return {
        mode,
        fallbackReason,
        start(track) {
            latest = null;
            post({ type: 'start', session: ++session, track });
        },
        push(packets, receivedAt) {
            // Several packets are usually views on one transport chunk; each buffer is listed once.
            post({ type: 'rtp', packets, receivedAt }, [...new Set(packets.map((packet) => packet.buffer as ArrayBuffer))]);
        },
        pushUnits: (units) => post({ type: 'units', units }),
        end: () => post({ type: 'end' }),
        stats: () => latest,
        close: () => worker.terminate(),
        playableCodecs: () => (codecs ??= webCodecsCodecs()),
    };
}

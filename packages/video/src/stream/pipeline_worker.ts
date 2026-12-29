import { canvasSink } from '../webcodecs/webcodecs_decoder.ts';
import { WebCodecsPipeline } from '../webcodecs/webcodecs_pipeline.ts';
import { STATS_INTERVAL_MS, type FromPipelineWorker, type ToPipelineWorker } from './pipeline_protocol.ts';

// Entry point of the Worker that depacketises and decodes one stream (see videoPipeline.ts).
// It has no network and no bridge access: the page feeds it RTP packets.

const post = (message: FromPipelineWorker, transfer: Transferable[] = []) : void => {
    self.postMessage(message, { transfer });
};

let pipeline: WebCodecsPipeline | null = null;
let session = 0;
let statsTimer: ReturnType<typeof setInterval> | undefined;

function postStats() : void {
    const stats = pipeline?.stats();
    if (stats) {
        post({ type: 'stats', session, stats });
    }
}

self.addEventListener('message', (event: MessageEvent<ToPipelineWorker>) => {
    const message = event.data;
    switch (message.type) {
        case 'output':
            pipeline = new WebCodecsPipeline(
                message.canvas ? canvasSink(message.canvas) : (frame) => post({ type: 'frame', frame }, [frame]),
                (text) => post({ type: 'log', message: text }),
            );

            return;
        case 'start':
            session = message.session;
            pipeline?.start(message.track);
            clearInterval(statsTimer);
            statsTimer = setInterval(postStats, STATS_INTERVAL_MS);

            return;
        case 'rtp':
            pipeline?.push(message.packets, message.receivedAt);

            return;
        case 'units':
            pipeline?.pushUnits(message.units);

            return;
        case 'end':
            clearInterval(statsTimer);
            pipeline?.end();
            postStats();

            return;
    }
});

function offscreenCanvas2d() : boolean {
    try {
        return typeof OffscreenCanvas === 'function' && new OffscreenCanvas(1, 1).getContext('2d') !== null;
    } catch {
        return false;
    }
}

post({ type: 'ready', videoDecoder: typeof VideoDecoder === 'function', offscreenCanvas2d: offscreenCanvas2d() });

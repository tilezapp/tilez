import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoPipeline } from '../../src/stream/video_pipeline.ts';

// Which mode `createVideoPipeline` picks for what the engine offers. Node has none of it: each
// test stubs what it needs. The MSE pipeline touches nothing of the page until `start`.

class FakeMediaSource {
    static isTypeSupported() : boolean {
        return true;
    }
}

/** A Worker that reports what it can do as soon as it is created. */
function fakeWorker(ready: { videoDecoder: boolean; offscreenCanvas2d: boolean }) {
    return class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: (() => void) | null = null;

        constructor() {
            setTimeout(() => this.onmessage?.({ data: { type: 'ready', ...ready } }));
        }

        postMessage() : void {}

        terminate() : void {}
    };
}

const canvas = { transferControlToOffscreen: () => ({}), getContext: () => ({}) } as unknown as HTMLCanvasElement;

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('createVideoPipeline', () => {
    it('plays through MediaSource on a page without VideoDecoder (not a secure context)', async () => {
        vi.stubGlobal('VideoDecoder', undefined);
        vi.stubGlobal('MediaSource', FakeMediaSource);
        vi.stubGlobal('isSecureContext', false);
        vi.stubGlobal('Worker', fakeWorker({ videoDecoder: false, offscreenCanvas2d: true }));

        const pipeline = await createVideoPipeline(canvas);
        expect(pipeline.mode).toBe('mse');
        expect(pipeline.fallbackReason).toBe('no VideoDecoder (not a secure page): MediaSource');
        expect(pipeline.stats()).toBeNull();
        pipeline.close();
    });

    it('takes ManagedMediaSource where it is the only one, and says when the engine has no VideoDecoder at all', async () => {
        vi.stubGlobal('VideoDecoder', undefined);
        vi.stubGlobal('ManagedMediaSource', FakeMediaSource);
        vi.stubGlobal('isSecureContext', true);

        const pipeline = await createVideoPipeline(canvas, { mode: 'worker' });
        expect(pipeline.mode).toBe('mse');
        expect(pipeline.fallbackReason).toBe('no VideoDecoder (not in this engine): ManagedMediaSource');
    });

    it('plays through MediaSource when asked to, also with VideoDecoder', async () => {
        vi.stubGlobal('VideoDecoder', class {});
        vi.stubGlobal('MediaSource', FakeMediaSource);

        const pipeline = await createVideoPipeline(canvas, { mode: 'mse' });
        expect(pipeline.mode).toBe('mse');
        expect(pipeline.fallbackReason).toBeNull();
    });

    it('cannot play through MediaSource without one', async () => {
        await expect(createVideoPipeline(canvas, { mode: 'mse' })).rejects.toThrow('MediaSource is not available in this engine');
    });

    it('keeps to WebCodecs where there is VideoDecoder', async () => {
        vi.stubGlobal('VideoDecoder', class {});
        vi.stubGlobal('MediaSource', FakeMediaSource);
        vi.stubGlobal('Worker', fakeWorker({ videoDecoder: true, offscreenCanvas2d: true }));

        const worker = await createVideoPipeline(canvas);
        expect(worker.mode).toBe('worker');
        expect(worker.fallbackReason).toBeNull();
        worker.close();

        const main = await createVideoPipeline(canvas, { mode: 'main' });
        expect(main.mode).toBe('main');

        vi.stubGlobal('Worker', undefined);
        const noWorker = await createVideoPipeline(canvas);
        expect(noWorker).toMatchObject({ mode: 'main', fallbackReason: 'no Worker in this engine' });
    });

    it('does as before where there is neither VideoDecoder nor MediaSource', async () => {
        vi.stubGlobal('VideoDecoder', undefined);
        vi.stubGlobal('Worker', fakeWorker({ videoDecoder: false, offscreenCanvas2d: true }));

        const pipeline = await createVideoPipeline(canvas);
        expect(pipeline).toMatchObject({ mode: 'main', fallbackReason: 'no VideoDecoder in a Worker' });
    });
});

describe('playableCodecs', () => {
    /** A VideoDecoder whose engine answers `supported` for H.265, and counts the questions. */
    function decoderAnswering(supported: boolean | Error) {
        const asked: string[] = [];
        const decoder = class {
            static async isConfigSupported(config: { codec: string }) : Promise<{ supported: boolean }> {
                asked.push(config.codec);
                if (supported instanceof Error) {
                    throw supported;
                }

                return { supported };
            }
        };

        return { decoder, asked };
    }

    it('asks WebCodecs once whether it decodes H.265, H.264 always first', async () => {
        const { decoder, asked } = decoderAnswering(true);
        vi.stubGlobal('VideoDecoder', decoder);
        vi.stubGlobal('Worker', fakeWorker({ videoDecoder: true, offscreenCanvas2d: true }));

        const pipeline = await createVideoPipeline(canvas);
        expect(await pipeline.playableCodecs()).toEqual(['h264', 'h265']);
        expect(await pipeline.playableCodecs()).toEqual(['h264', 'h265']);
        expect(asked).toEqual(['hvc1.1.6.L120.90']);
        pipeline.close();
    });

    it('keeps to H.264 where WebCodecs says no, cannot answer or is not asked', async () => {
        vi.stubGlobal('VideoDecoder', decoderAnswering(false).decoder);
        expect(await (await createVideoPipeline(canvas, { mode: 'main' })).playableCodecs()).toEqual(['h264']);

        vi.stubGlobal('VideoDecoder', decoderAnswering(new TypeError('unknown codec')).decoder);
        expect(await (await createVideoPipeline(canvas, { mode: 'main' })).playableCodecs()).toEqual(['h264']);

        vi.stubGlobal('VideoDecoder', class {});
        expect(await (await createVideoPipeline(canvas, { mode: 'main' })).playableCodecs()).toEqual(['h264']);
    });

    it('asks MediaSource in MSE playback', async () => {
        const types: string[] = [];
        vi.stubGlobal('VideoDecoder', undefined);
        vi.stubGlobal('MediaSource', class {
            static isTypeSupported(type: string) : boolean {
                types.push(type);

                return type.includes('hvc1');
            }
        });
        expect(await (await createVideoPipeline(canvas)).playableCodecs()).toEqual(['h264', 'h265']);
        expect(types).toEqual(['video/mp4; codecs="hvc1.1.6.L120.90"']);

        vi.stubGlobal('MediaSource', class {
            static isTypeSupported() : boolean {
                return false;
            }
        });
        expect(await (await createVideoPipeline(canvas)).playableCodecs()).toEqual(['h264']);
    });
});

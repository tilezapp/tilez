import { encodePictureFrame, encodeQoi, type PictureFrame, type TouchPhase } from '@tilez/display-protocol';
import type { Cdp, CdpEvent } from './cdp.ts';
import { changedBlocks, crop, regionsOf, type Region } from './frames.ts';
import { decodePng, type RgbFrame } from './png.ts';

// A display page's pictures and touches (docs/specs/displays.md DY-24 to DY-26), as measured on the
// board (worklogs of 2026-12-19). Chromium's screencast says each change; the newest frame is
// compared with what the display was sent, and what changed goes as pictures: tiles whole as QOI;
// most of the screen as one picture, QOI where small enough, else a JPEG made by Chromium, its exact
// version following in strips once the page is still. One batch on its way at a time: the next goes
// once the display has said each picture drawn, from the newest frame. Touches are played into the
// page at its own pixels.

/** A change of more than this part of the screen goes as one picture of it. */
const LARGE = 0.4;
/** The whole screen goes as QOI up to this size (an interface: 53 to 115 KB measured), else as JPEG (a photo: 400 KB and more). */
const EXACT_LIMIT = 200 * 1024;
/** A tile whose QOI is larger than this is a photo: the screen goes as JPEG instead. */
const TILE_LIMIT = 120 * 1024;
/** Still for this long, the exact version of a JPEG follows. */
const STILL_MS = 400;
/** Rows per strip of that exact version: a new change waits for one strip at most. */
const STRIP = 90;
const JPEG_QUALITY = 90;
/** The tiles' places are read again this long after a touch ends: a tap may change the screen. */
const TILES_AFTER_TOUCH_MS = 600;
/** A display that says nothing drawn within this long is sent the next pictures anyway. */
const DRAWN_WITHIN_MS = 5_000;

export interface DisplayStreamOptions {
    cdp: Cdp;
    sessionId: string;
    /** The page's scale: the display's pixels per page pixel. */
    scale: number;
    /** The display's screen, in its pixels. */
    screen: { width: number; height: number };
    log: (message: string) => void;
}

export interface DisplayStream {
    /** Where the pictures go: the display's connection; none while it is away. */
    attach(send: ((frame: Uint8Array) => void) | undefined) : void;
    /** The display said a picture drawn. */
    drawn(id: number) : void;
    touch(phase: TouchPhase, x: number, y: number) : void;
    stop() : void;
}

export function startDisplayStream(options: DisplayStreamOptions) : DisplayStream {
    const { cdp, sessionId, scale, screen, log } = options;
    const send = <T = Record<string, unknown>>(method: string, params: object = {}) => cdp.send<T>(method, params, sessionId);
    let sink: ((frame: Uint8Array) => void) | undefined;
    /** What the display has, or will have once it drew what is on its way. */
    let sent: RgbFrame | undefined;
    let newest: string | undefined;
    let tiles: Region[] = [];
    let isBusy = false;
    let isStopped = false;
    let nextId = 1;
    let lastChange = 0;
    let stillTimer: NodeJS.Timeout | undefined;
    let drawnTimer: NodeJS.Timeout | undefined;
    const waiting = new Set<number>();
    const lossyStrips = new Set<number>();

    async function readTiles() : Promise<void> {
        const { result } = await send<{ result: { value?: string } }>('Runtime.evaluate', {
            returnByValue: true,
            expression: `JSON.stringify([...document.querySelectorAll('[data-tile]')].map((element) => element.getBoundingClientRect()).filter((box) => box.width > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight).map((box) => ({ x: box.x * ${scale}, y: box.y * ${scale}, width: box.width * ${scale}, height: box.height * ${scale} })))`,
        });

        tiles = JSON.parse(result.value ?? '[]') as Region[];
    }

    /** The pictures that bring the display from what it was sent to `frame`. */
    async function picturesOf(frame: RgbFrame) : Promise<Omit<PictureFrame, 'id'>[]> {
        const blocks = changedBlocks(sent, frame);

        if (blocks.length === 0) {
            return [];
        }

        const regions = regionsOf(blocks, tiles, screen);
        const area = regions.reduce((sum, region) => sum + region.width * region.height, 0);

        if (sent === undefined || area > LARGE * screen.width * screen.height) {
            return wholeScreen(frame);
        }

        const pictures = regions.map((region) => ({ format: 'qoi' as const, ...region, bytes: encodeQoi(crop(frame, region)) }));

        return pictures.some((picture) => picture.bytes.length > TILE_LIMIT) ? wholeScreen(frame) : pictures;
    }

    async function wholeScreen(frame: RgbFrame) : Promise<Omit<PictureFrame, 'id'>[]> {
        const whole = { x: 0, y: 0, width: frame.width, height: frame.height };
        const exact = encodeQoi(frame);

        if (exact.length <= EXACT_LIMIT) {
            lossyStrips.clear();

            return [{ format: 'qoi', ...whole, bytes: exact }];
        }

        // A photo: Chromium's own JPEG, standard, of the whole page (DY-25).
        const { data } = await send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY });

        for (let strip = 0; strip < Math.ceil(frame.height / STRIP); strip++) {
            lossyStrips.add(strip);
        }

        return [{ format: 'jpeg', ...whole, bytes: Buffer.from(data, 'base64') }];
    }

    function post(pictures: readonly Omit<PictureFrame, 'id'>[]) : void {
        for (const picture of pictures) {
            const id = nextId++;

            waiting.add(id);
            sink?.(encodePictureFrame({ ...picture, id }));
        }

        clearTimeout(drawnTimer);
        drawnTimer = setTimeout(() => {
            log(`displays: ${waiting.size} pictures not said drawn within ${DRAWN_WITHIN_MS / 1000} s; going on`);
            waiting.clear();
            void pump();
        }, DRAWN_WITHIN_MS);
        drawnTimer.unref();
    }

    async function pump() : Promise<void> {
        if (isBusy || isStopped || !sink || waiting.size > 0) {
            return;
        }

        isBusy = true;

        try {
            if (newest !== undefined) {
                const frame = decodePng(Buffer.from(newest, 'base64'));
                newest = undefined;

                const pictures = await picturesOf(frame);

                if (pictures.length > 0) {
                    sent = frame;
                    lastChange = Date.now();
                    post(pictures);
                    clearTimeout(stillTimer);
                    stillTimer = setTimeout(() => void pump(), STILL_MS + 10);
                }
            } else if (lossyStrips.size > 0 && sent !== undefined && Date.now() - lastChange >= STILL_MS) {
                // Still: the exact version, one strip at a time.
                const strip = Math.min(...lossyStrips);
                const region = { x: 0, y: strip * STRIP, width: sent.width, height: Math.min(STRIP, sent.height - strip * STRIP) };

                lossyStrips.delete(strip);
                post([{ format: 'qoi', ...region, bytes: encodeQoi(crop(sent, region)) }]);
            }
        } catch (error) {
            log(`displays: a picture failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            isBusy = false;
        }
    }

    const stopListening = cdp.onEvent((event: CdpEvent) => {
        if (event.sessionId !== sessionId || event.method !== 'Page.screencastFrame' || isStopped) {
            return;
        }

        void send('Page.screencastFrameAck', { sessionId: event.params.sessionId }).catch(() => {});
        newest = event.params.data as string;
        void pump();
    });

    async function startScreencast() : Promise<void> {
        await readTiles();
        await send('Page.startScreencast', { format: 'png', maxWidth: screen.width, maxHeight: screen.height, everyNthFrame: 1 });
    }

    void startScreencast().catch((error: unknown) => log(`displays: the page's screencast did not start: ${error instanceof Error ? error.message : String(error)}`));

    return {
        attach(next) {
            sink = next;
            // A new connection: everything again, from a fresh frame; nothing waits for the one before.
            sent = undefined;
            waiting.clear();
            clearTimeout(drawnTimer);
            lossyStrips.clear();

            if (next) {
                void send('Page.stopScreencast').then(startScreencast).catch(() => {});
            }
        },

        drawn(id) {
            if (waiting.delete(id) && waiting.size === 0) {
                clearTimeout(drawnTimer);
                void pump();
            }
        },

        touch(phase, x, y) {
            const type = phase === 'down' ? 'touchStart' : phase === 'move' ? 'touchMove' : 'touchEnd';
            // Touch emulation is on: Chromium takes a touch at the page's pixels (DY-26).
            const touchPoints = phase === 'up' ? [] : [{ x: x / scale, y: y / scale }];

            void send('Input.dispatchTouchEvent', { type, touchPoints }).catch((error: unknown) => log(`displays: a touch failed: ${error instanceof Error ? error.message : String(error)}`));

            if (phase === 'up') {
                setTimeout(() => void readTiles().catch(() => {}), TILES_AFTER_TOUCH_MS).unref();
            }
        },

        stop() {
            isStopped = true;
            clearTimeout(stillTimer);
            clearTimeout(drawnTimer);
            stopListening();
            void send('Page.stopScreencast').catch(() => {});
        },
    };
}

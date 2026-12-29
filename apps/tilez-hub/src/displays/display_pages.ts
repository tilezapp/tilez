import { randomBytes } from 'node:crypto';
import type http from 'node:http';
import type { PairedClient } from '@tilez/server-core';
import type { Cdp } from './cdp.ts';
import type { TouchPhase } from '@tilez/display-protocol';
import { launchChromium, type Chromium, type ChromiumConfig } from './chromium.ts';
import { startDisplayStream, type DisplayStream } from './display_stream.ts';

// A page for each display that is in (docs/specs/displays.md DY-20): the app at the display's
// dashboard in display mode (`?display`, DY-22), in the hub's Chromium, with a session of the
// display's own, which the hub knows only from this machine and only as a reader (DY-27). Opened
// when the display comes in, closed a minute after it goes; Chromium started for the first page and
// stopped ten minutes after the last (DY-23).

/** The cookie a display's page is known by, set in its own browser context. */
export const PAGE_COOKIE = 'casa_display_page';
/** The displays' scale (DY-20, chosen on the board, 2026-12-19): a page of 480 × 480 on 720 × 720. */
export const DISPLAY_SCALE = 1.5;

const KEEP_PAGE_MS = 60_000;
const KEEP_CHROMIUM_MS = 10 * 60_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export interface DisplayPagesOptions {
    chromium: ChromiumConfig;
    profileDir: string;
    /** The hub's own address for its pages, once it listens: `http://127.0.0.1:<port>`. */
    origin: () => string | undefined;
    /** A dashboard's name by its id; none when the hub has no such dashboard (any more). */
    dashboardNameOf: (id: string) => Promise<string | undefined>;
    log: (message: string) => void;
    keepPageMs?: number;
    keepChromiumMs?: number;
}

/** A display's connection to its page: pictures to it, its touches and "drawn" to the page. */
export interface PageLink {
    touch(phase: TouchPhase, x: number, y: number) : void;
    drawn(id: number) : void;
    /** The connection went: pictures wait for the next. */
    detach() : void;
}

export interface DisplayPages {
    /** The client of a display's page, by its cookie, from this machine only: the service's `principal`. */
    clientOf(request: http.IncomingMessage) : PairedClient | null;
    /** A display came in: its page opens, or stays where it was about to close. */
    open(client: PairedClient, screen: { width: number; height: number }, dashboard: string | undefined) : void;
    /** The dashboard chosen for a display changed (DY-13). */
    show(id: string, dashboard: string | undefined) : void;
    /** A display went: its page closes in a minute, or at once (removed). */
    left(id: string, options: { now: boolean }) : void;
    /** A page's DevTools session, once it is open. */
    sessionOf(id: string) : { cdp: Cdp; sessionId: string } | undefined;
    /** The display's connection, for its page's pictures and touches (DY-24, DY-26); none without a page. */
    attach(id: string, send: (frame: Uint8Array) => void) : PageLink | undefined;
    close() : Promise<void>;
}

interface Page {
    readonly client: PairedClient;
    readonly secret: string;
    readonly screen: { width: number; height: number };
    dashboard: string | undefined;
    browserContextId?: string;
    sessionId?: string;
    closing?: NodeJS.Timeout;
    stream?: DisplayStream;
    /** The display's connection, while it is there. */
    sink?: (frame: Uint8Array) => void;
}

export function createDisplayPages(options: DisplayPagesOptions) : DisplayPages {
    const { chromium: chromiumConfig, profileDir, origin, dashboardNameOf, log, keepPageMs = KEEP_PAGE_MS, keepChromiumMs = KEEP_CHROMIUM_MS } = options;
    const pages = new Map<string, Page>();
    const bySecret = new Map<string, Page>();
    let chromium: Promise<Chromium> | undefined;
    /** The browser once it runs, for the pages' sessions. */
    let running: Chromium | undefined;
    let stopping: NodeJS.Timeout | undefined;

    function startChromium() : Promise<Chromium> {
        clearTimeout(stopping);

        if (!chromium) {
            const starting = launchChromium({ config: chromiumConfig, scale: DISPLAY_SCALE, profileDir, log });

            chromium = starting;
            starting.then(
                (started) => {
                    running = started;
                    log('displays: Chromium started');
                    void started.exited().then(() => {
                        if (chromium === starting) {
                            chromium = undefined;
                        }

                        if (running === started) {
                            running = undefined;
                        }

                        for (const page of pages.values()) {
                            page.stream?.stop();
                            delete page.stream;
                            delete page.sessionId;
                            delete page.browserContextId;
                        }

                        log('displays: Chromium stopped');
                    });
                },
                () => {
                    chromium = undefined;
                },
            );
        }

        return chromium;
    }

    function stopChromiumLater() : void {
        clearTimeout(stopping);
        stopping = setTimeout(() => {
            const browser = chromium;

            chromium = undefined;
            running = undefined;
            void browser?.then((started) => started.stop(), () => {});
        }, keepChromiumMs);
        stopping.unref();
    }

    async function addressOf(page: Page) : Promise<string> {
        const base = origin();
        const name = page.dashboard === undefined ? undefined : await dashboardNameOf(page.dashboard);

        if (base === undefined) {
            throw new Error('the hub does not listen yet');
        }

        // No dashboard chosen, or it is gone: the page says to choose one on the admin page (DY-13).
        return name === undefined ? `${base}/dash?display` : `${base}/dash/${encodeURIComponent(name)}?display`;
    }

    async function openPage(page: Page) : Promise<void> {
        const browser = await startChromium();
        const { cdp } = browser;
        const { browserContextId } = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: true });
        const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
        const send = (method: string, params: object = {}) => cdp.send(method, params, sessionId);
        const width = Math.round(page.screen.width / DISPLAY_SCALE);
        const height = Math.round(page.screen.height / DISPLAY_SCALE);

        page.browserContextId = browserContextId;
        page.sessionId = sessionId;

        await send('Network.setCookie', { name: PAGE_COOKIE, value: page.secret, url: origin(), httpOnly: true, sameSite: 'Strict' });
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: DISPLAY_SCALE, mobile: true, screenWidth: width, screenHeight: height });
        await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await send('Emulation.setFocusEmulationEnabled', { enabled: true });
        await send('Page.enable');
        await send('Page.navigate', { url: await addressOf(page) });
        page.stream = startDisplayStream({ cdp, sessionId, scale: DISPLAY_SCALE, screen: page.screen, log });
        page.stream.attach(page.sink);
        log(`displays: opened the page of "${page.client.name}" (${width} x ${height} at ${DISPLAY_SCALE})`);
    }

    function closePage(id: string) : void {
        const page = pages.get(id);

        if (!page) {
            return;
        }

        clearTimeout(page.closing);
        page.stream?.stop();
        pages.delete(id);
        bySecret.delete(page.secret);

        if (page.browserContextId !== undefined) {
            const context = page.browserContextId;

            void chromium?.then((browser) => browser.cdp.send('Target.disposeBrowserContext', { browserContextId: context })).catch(() => {});
        }

        log(`displays: closed the page of "${page.client.name}"`);

        if (pages.size === 0) {
            stopChromiumLater();
        }
    }

    return {
        clientOf(request) {
            const secret = /(?:^|;\s*)casa_display_page=([A-Za-z0-9_-]+)/.exec(request.headers.cookie ?? '')?.[1];
            const page = secret === undefined ? undefined : bySecret.get(secret);

            if (!page || !LOOPBACK.has(request.socket.remoteAddress ?? '')) {
                return null;
            }

            // The display's own client, as a reader: it shows its dashboard, and changes nothing (DY-27).
            return { ...page.client, role: 'reader' };
        },

        open(client, screen, dashboard) {
            const known = pages.get(client.id);

            if (known) {
                clearTimeout(known.closing);
                delete known.closing;

                if (known.dashboard !== dashboard) {
                    this.show(client.id, dashboard);
                }

                return;
            }

            const page: Page = { client, secret: randomBytes(24).toString('base64url'), screen, dashboard };

            pages.set(client.id, page);
            bySecret.set(page.secret, page);
            openPage(page).catch((error: unknown) => log(`displays: the page of "${client.name}" did not open: ${error instanceof Error ? error.message : String(error)}`));
        },

        show(id, dashboard) {
            const page = pages.get(id);

            if (!page) {
                return;
            }

            page.dashboard = dashboard;

            const sessionId = page.sessionId;

            if (sessionId === undefined) {
                return;
            }

            void (async () => {
                const browser = await startChromium();

                await browser.cdp.send('Page.navigate', { url: await addressOf(page) }, sessionId);
            })().catch((error: unknown) => log(`displays: the page of "${page.client.name}" did not change dashboards: ${error instanceof Error ? error.message : String(error)}`));
        },

        left(id, { now }) {
            const page = pages.get(id);

            if (!page) {
                return;
            }

            if (now) {
                return closePage(id);
            }

            clearTimeout(page.closing);
            page.closing = setTimeout(() => closePage(id), keepPageMs);
            page.closing.unref();
        },

        sessionOf(id) {
            const page = pages.get(id);

            // Only once Chromium runs: the page's session is on its connection.
            return page?.sessionId === undefined || running === undefined ? undefined : { cdp: running.cdp, sessionId: page.sessionId };
        },

        attach(id, send) {
            const page = pages.get(id);

            if (!page) {
                return undefined;
            }

            page.sink = send;
            page.stream?.attach(send);

            return {
                touch: (phase, x, y) => page.stream?.touch(phase, x, y),
                drawn: (pictureId) => page.stream?.drawn(pictureId),
                detach: () => {
                    if (page.sink === send) {
                        delete page.sink;
                        page.stream?.attach(undefined);
                    }
                },
            };
        },

        async close() {
            clearTimeout(stopping);

            for (const page of pages.values()) {
                clearTimeout(page.closing);
                page.stream?.stop();
            }

            pages.clear();
            bySecret.clear();

            const browser = chromium;

            chromium = undefined;
            running = undefined;
            await browser?.then((started) => started.stop(), () => {});
        },
    };
}

import type { Bridge } from '@tilez/bridge';
import type { HubWord } from '../bridge/server_transport.ts';
import { readServerInfo, reportPresence, serverLink } from './casa_server.ts';

// An app tells its Tilez Hub which of the hub's dashboards it shows, if any, so that the hub's admin
// page lists it as online with it (docs/specs/hub-usability.md HB-18): when that changes, every
// minute while the app is in front, and once more when it goes to the background, so that it is
// offline at once. Only a hub that offers `presence` is told; one that is not reached is told at the
// next report. A page of the hub tells its hub over its bridge connection instead
// (server_transport.ts). The hub's answer says what it has of that dashboard, found by its id where
// the app knows it: its version, its name, or that it is gone, which the app follows as a page
// follows the hub's word (HB-1, HB-4 to HB-7: follow_hub.ts).

/** How often an app in front tells its hub (the hub's side: presence.ts, APP_REPORT_MS). */
export const REPORT_EVERY_MS = 60_000;

export interface PresenceReport {
    dashboard?: string | undefined;
    id?: string | undefined;
    away?: boolean;
}

/** One of the hub's dashboards, by name, with its id where it is known. */
export interface Shown {
    dashboard: string;
    id?: string | undefined;
}

export interface PresenceReporter {
    /** One of the hub's dashboards; undefined: none of them. */
    show(shown: Shown | undefined) : void;
    setForeground(isForeground: boolean) : void;
    stop() : void;
}

interface Timers {
    setInterval(callback: () => void, ms: number) : unknown;
    clearInterval(timer: unknown) : void;
}

const TIMERS: Timers = {
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
};

/** Tells the hub at once, then as above, while the app is in front; `send` may fail, and is tried again at the next report. */
export function startPresenceReporter(send: (report: PresenceReport) => Promise<void>, timers: Timers = TIMERS) : PresenceReporter {
    let shown: Shown | undefined;
    let isForeground = true;
    let isStopped = false;
    let timer: unknown;

    const tell = (report: PresenceReport) : void => {
        // Not told this time: told at the next report.
        send(report).catch(() => undefined);
    };

    const tellShown = () : void => {
        if (!isStopped && isForeground) {
            tell(shown === undefined ? { dashboard: undefined } : { dashboard: shown.dashboard, ...(shown.id === undefined ? {} : { id: shown.id }) });
        }
    };

    const startTimer = () : void => {
        timer = timers.setInterval(tellShown, REPORT_EVERY_MS);
    };

    const stopTimer = () : void => {
        if (timer !== undefined) {
            timers.clearInterval(timer);
            timer = undefined;
        }
    };

    tellShown();
    startTimer();

    return {
        show(next) {
            if (next?.dashboard === shown?.dashboard && next?.id === shown?.id) {
                return;
            }

            shown = next;
            tellShown();
        },

        setForeground(next) {
            if (next === isForeground || isStopped) {
                return;
            }

            isForeground = next;
            stopTimer();

            if (isForeground) {
                tellShown();
                startTimer();
            } else {
                tell({ away: true });
            }
        },

        stop() {
            isStopped = true;
            stopTimer();
        },
    };
}

/** The hub's answer to a report of a dashboard, as the word a page hears of it. */
export function wordOfAnswer(report: Shown, answer: { id?: string; name?: string; version?: string; gone?: boolean }) : HubWord | undefined {
    const id = answer.id ?? report.id;

    if (answer.gone) {
        return { type: 'deleted', dashboard: report.dashboard, id };
    }

    if (answer.name === undefined) {
        return undefined;
    }

    if (answer.name !== report.dashboard) {
        return { type: 'renamed', dashboard: answer.name, from: report.dashboard, id };
    }

    return answer.version === undefined ? undefined : { type: 'changed', dashboard: answer.name, version: answer.version, id };
}

/**
 * How an app tells its hub: through the hub it joined, read again each time (it may join one later,
 * or another), if that hub offers `presence`. Nothing for an app that joined none. `onWord`: the
 * hub's answer, as the word a page hears.
 */
export function hubPresenceSender(bridge: Bridge, onWord?: (word: HubWord) => void) : (report: PresenceReport) => Promise<void> {
    const offersPresence = new Map<string, boolean>();

    return async (report) => {
        const link = await serverLink(bridge);

        if (link?.kind !== 'app') {
            return;
        }

        let offers = offersPresence.get(link.url);

        if (offers === undefined) {
            offers = (await readServerInfo(bridge, link))?.offers.includes('presence') ?? false;
            offersPresence.set(link.url, offers);
        }

        if (!offers) {
            return;
        }

        const answer = await reportPresence(bridge, link, report);
        const word = report.dashboard === undefined ? undefined : wordOfAnswer({ dashboard: report.dashboard, id: report.id }, answer);

        if (word) {
            onWord?.(word);
        }
    };
}

import { isDashboardName, type ClientPresence, type DashboardChange } from '@tilez/server-core';

// What the browsers and apps that joined the hub show now, and whether they are online
// (docs/specs/hub-usability.md HB-18), for the admin page. In memory only: a restart forgets it, and
// the pages and apps tell it again. A browser's page tells it over its bridge connection, and the
// browser is online while one of its pages has that open; with several tabs, it shows what each of
// them does. An app has no such connection: it tells the hub over HTTP when it shows another
// dashboard and every minute while it is in front, and is online until a report is late or it says
// it went to the background.
//
// The other way, the hub tells its open pages when one of its dashboards is saved, renamed or
// deleted (`tellPages`, HB-4, HB-6, HB-7), so that a page showing it follows; an app learns it from
// the answer to its report (presence_module.ts).

/** How often an app in front tells the hub what it shows (the app's side: hub_presence.ts). */
export const APP_REPORT_MS = 60_000;
/** An app is online this long after its last report: one report may go missing. */
export const APP_ONLINE_MS = 2.5 * APP_REPORT_MS;

/** What a page or an app says it shows: one of the hub's dashboards, by name, or none of them. */
export interface Showing {
    dashboard?: string | undefined;
}

/** A dashboard's id (dashboard_store.ts). */
const ID_PATTERN = /^[0-9a-f]{16}$/;

/** An app's report, with the dashboard's id where it knows it; `away`: it went to the background, and is offline from now. */
export interface AppReport extends Showing {
    id?: string | undefined;
    away?: boolean | undefined;
}

/** What the hub tells its open pages: one of its dashboards was saved, with its new version, renamed, or deleted. */
export type HubNews =
    | { type: 'changed'; dashboard: string; version: string; id?: string | undefined }
    | { type: 'renamed'; dashboard: string; from: string; id?: string | undefined }
    | { type: 'deleted'; dashboard: string; id?: string | undefined };

/** The dashboards module's change, as the hub tells it. */
export function newsOf(change: DashboardChange) : HubNews {
    switch (change.kind) {
        case 'saved':
            return { type: 'changed', dashboard: change.name, version: change.version, id: change.id };

        case 'renamed':
            return { type: 'renamed', dashboard: change.to, from: change.from, id: change.id };

        case 'deleted':
            return { type: 'deleted', dashboard: change.name, id: change.id };
    }
}

/** A browser's page with its bridge connection open. */
export interface PresencePage {
    show(dashboard: string | undefined) : void;
    close() : void;
}

export interface Presence {
    /**
     * A page of the browser opened its bridge connection: the browser is online until the page
     * closes it. `tell` sends the page a text message.
     */
    openPage(clientId: string, tell?: (text: string) => void) : PresencePage;
    report(clientId: string, report: AppReport, now?: number) : void;
    of(clientId: string, now?: number) : ClientPresence;
    /** Tells every open page; a page that does not show that dashboard lets it be. */
    tellPages(message: HubNews) : void;
}

/**
 * What a page or an app sent, as `Showing` or `AppReport`: `{ "dashboard": "<name>" }`, without it
 * for none of the hub's, `"away": true` from an app going to the background. Null for anything else,
 * a name that is no dashboard's among it.
 */
export function reportOf(value: unknown) : AppReport | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return null;
    }

    const { dashboard, id, away } = value as Record<string, unknown>;
    const isBadName = dashboard !== undefined && dashboard !== null && (typeof dashboard !== 'string' || !isDashboardName(dashboard));
    const isBadId = id !== undefined && (typeof id !== 'string' || !ID_PATTERN.test(id));

    if (isBadName || isBadId || (away !== undefined && typeof away !== 'boolean')) {
        return null;
    }

    return { ...(typeof dashboard === 'string' ? { dashboard } : {}), ...(typeof id === 'string' ? { id } : {}), ...(away === true ? { away } : {}) };
}

export function createPresence() : Presence {
    /** Each browser's open pages, what each shows, and how to tell it. */
    const pages = new Map<string, Set<{ dashboard: string | undefined; tell: ((text: string) => void) | undefined }>>();
    const apps = new Map<string, { dashboard: string | undefined; at: number; isAway: boolean }>();

    return {
        openPage(clientId, tell) {
            const page: { dashboard: string | undefined; tell: ((text: string) => void) | undefined } = { dashboard: undefined, tell };
            const open = pages.get(clientId) ?? new Set();

            open.add(page);
            pages.set(clientId, open);

            return {
                show(dashboard) {
                    page.dashboard = dashboard;
                },

                close() {
                    open.delete(page);

                    if (open.size === 0 && pages.get(clientId) === open) {
                        pages.delete(clientId);
                    }
                },
            };
        },

        report(clientId, { dashboard, away = false }, now = Date.now()) {
            apps.set(clientId, { dashboard: away ? undefined : dashboard, at: now, isAway: away });
        },

        of(clientId, now = Date.now()) {
            const open = [...(pages.get(clientId) ?? [])];
            const app = apps.get(clientId);
            const isAppOnline = app !== undefined && !app.isAway && now - app.at < APP_ONLINE_MS;
            const shown = [...open.map((page) => page.dashboard), ...(isAppOnline ? [app.dashboard] : [])];

            return {
                online: open.length > 0 || isAppOnline,
                showing: [...new Set(shown.filter((name): name is string => name !== undefined))],
            };
        },

        tellPages(message) {
            const text = JSON.stringify(message);

            for (const open of pages.values()) {
                for (const page of open) {
                    page.tell?.(text);
                }
            }
        },
    };
}

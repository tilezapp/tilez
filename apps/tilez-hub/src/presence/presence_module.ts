import { readJson, sendJson, type DashboardStore, type ServiceModule } from '@tilez/server-core';
import { reportOf, type Presence } from './presence.ts';

/** One of the hub's dashboards, as an app's answer names it. */
export interface FoundDashboard {
    id?: string | undefined;
    name: string;
    version: string;
}

// An app's word of what it shows (docs/specs/hub-usability.md HB-18): `PUT /api/presence` with
// `{ "dashboard": "<name>" }`, without it for none of the hub's, or `{ "away": true }` when it goes
// to the background. Its name makes the server offer `presence` (GET /api/server), so that an app
// tells only a hub that listens. A browser's pages tell it over their bridge connections instead.
// The answer says what the hub has of the dashboard the app shows, `{ "id", "name", "version" }`,
// found by its id where the app knows it (HB-5), else by its name: so that an app in front learns
// of a new version, a new name or a delete (`{ "gone": true }`) within a minute (HB-1, HB-4, HB-6,
// HB-7), as a page does over its connection.

export const PRESENCE_PATH = '/api/presence';

/** The `find` of a store: by id first, else by name, so that an id lost with its file still finds the dashboard by its name. */
export function findIn(store: DashboardStore) : (wanted: { id?: string | undefined; name?: string | undefined }) => Promise<FoundDashboard | undefined> {
    return async ({ id, name }) => {
        const entries = await store.list();

        return (id === undefined ? undefined : entries.find((entry) => entry.id === id)) ?? entries.find((entry) => entry.name === name);
    };
}

/** `find`: the hub's dashboard of that id, else of that name; undefined when it has neither. */
export function createPresenceModule(presence: Presence, find: (wanted: { id?: string | undefined; name?: string | undefined }) => Promise<FoundDashboard | undefined>) : ServiceModule {
    return {
        name: 'presence',
        routes: [
            {
                method: 'PUT',
                path: PRESENCE_PATH,
                permission: 'app',
                bodyLimit: 1024,
                async handle({ request, reply, client }) {
                    if (client?.kind !== 'app') {
                        return sendJson(reply, 400, { error: 'For the Tilez apps: a browser\'s page tells it over its bridge connection.' });
                    }

                    const report = reportOf(readJson(request));

                    if (!report) {
                        return sendJson(reply, 400, { error: 'Send { "dashboard": one of the hub\'s dashboards, or nothing }, or { "away": true }.' });
                    }

                    presence.report(client.id, report);

                    if (report.dashboard === undefined && report.id === undefined) {
                        return sendJson(reply, 200, {});
                    }

                    const found = await find({ id: report.id, name: report.dashboard });

                    if (!found) {
                        // Without an id, a dashboard renamed and one deleted look the same: nothing is said.
                        return sendJson(reply, 200, report.id === undefined ? {} : { gone: true });
                    }

                    sendJson(reply, 200, { ...(found.id === undefined ? {} : { id: found.id }), name: found.name, version: found.version });
                },
            },
        ],
    };
}

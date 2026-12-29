import { migrateDashboardText, parseDashboard } from '@tilez/model';
import type { RequestContext, ServiceModule } from '../service/http_service.ts';
import { readJson, readText, sendJson } from '../service/responses.ts';
import { DashboardRefusedError, type ChangeResult, type DashboardStore, type SaveCondition } from './dashboard_store.ts';

// The dashboards module (decision §11; Phase 3 E3): paired browsers and apps list the dashboards,
// read one, and save one, saying which version they had (S-5). The admin page deletes, renames,
// duplicates (docs/specs/casa-server.md CS-7) and migrates them, also saying which version they had (docs/specs/server-admin.md, A-5, A-12);
// since 2026-11-06 an app device that is an admin does too (the owner: Settings → Dashboards renames
// and deletes in every place, and Tilez Cloud has no admin page for a home; accounts-and-storage AS-5). A dashboard is checked before it
// is kept, as the app checks it. It holds the dashboard's credentials (decision §12), so it is never
// logged, and only paired clients reach it. A dashboard's id, where the store has ids, is in the
// list, in the `Tilez-Dashboard-Id` header of a read, and in the answers to a save, a rename and a
// copy (hub-usability.md HB-5).

const PREFIX = '/api/dashboards/';
const RENAME = '/rename';
const DUPLICATE = '/duplicate';
const MIGRATE = '/migrate';
const BAD_NAME = 'Not a dashboard name: letters, digits, spaces, ".", "_" and "-", at most 64.';
/** Far above any dashboard (a large one is about 20 kB). */
const MAX_DASHBOARD_BYTES = 2 * 1024 * 1024;
/** How many of a refused dashboard's problems are sent back. */
const MAX_ISSUES = 20;

function nameIn(context: RequestContext) : string {
    return decodeURIComponent(context.url.pathname.slice(PREFIX.length));
}

/** The version of `If-Match: "<version>"`; a delete or a rename must name one. */
function versionIn(context: RequestContext) : string | undefined {
    const ifMatch = context.request.headers['if-match'];

    return typeof ifMatch === 'string' && ifMatch.trim() !== '*' ? ifMatch.trim().replace(/^"|"$/g, '') : undefined;
}

/** `If-Match: "<version>"` over that version, `If-None-Match: *` only as a new one; neither: refused. */
function conditionOf(context: RequestContext) : SaveCondition | undefined {
    const ifMatch = context.request.headers['if-match'];
    if (typeof ifMatch === 'string') {
        return ifMatch.trim() === '*' ? 'any' : { version: ifMatch.trim().replace(/^"|"$/g, '') };
    }

    return context.request.headers['if-none-match'] === '*' ? 'new' : undefined;
}

/** A dashboard saved (or its format updated), renamed or deleted, with its id where the store has ids. */
export type DashboardChange =
    | { kind: 'saved'; name: string; version: string; id?: string | undefined }
    | { kind: 'renamed'; from: string; to: string; id?: string | undefined }
    | { kind: 'deleted'; name: string; id?: string | undefined };

/** The header a dashboard's read gives its id in. */
export const DASHBOARD_ID_HEADER = 'Tilez-Dashboard-Id';

export interface DashboardsOptions {
    /** A dashboard changed: tilez-hub tells its pages and apps (hub-usability.md HB-4, HB-6, HB-7). */
    onChange?: (space: string, change: DashboardChange) => void;
}

/** `storeFor` gives the dashboards of a space (permissions.ts): tilez-hub has one. */
export function createDashboardsModule(storeFor: (space: string) => DashboardStore, log: (message: string) => void, options: DashboardsOptions = {}) : ServiceModule {
    async function save(context: RequestContext) : Promise<void> {
        const { request, reply, client } = context;
        const store = storeFor(context.space);
        const name = nameIn(context);
        const condition = conditionOf(context);
        if (condition === undefined) {
            return sendJson(reply, 428, { error: 'Say which version is replaced (If-Match), or that it is new (If-None-Match: *).' });
        }

        const text = readText(request);

        const parsed = parseDashboard(text);
        if (!parsed.ok) {
            return sendJson(reply, 422, { error: 'The dashboard is not valid.', issues: parsed.issues.slice(0, MAX_ISSUES) });
        }

        let result;
        try {
            result = await store.save(name, text, condition);
        } catch (error) {
            if (error instanceof DashboardRefusedError) {
                return sendJson(reply, 422, { error: error.message });
            }

            return sendJson(reply, 400, { error: BAD_NAME });
        }
        if (!result.ok) {
            const why = result.current === undefined ? 'there is no such dashboard' : 'it was changed since';
            log(`dashboards: "${client?.name}" could not save "${name}": ${why}`);

            return sendJson(reply, 412, { error: `Not saved: ${why}.`, version: result.current });
        }

        log(`dashboards: "${client?.name}" ${result.created ? 'made' : 'saved'} "${name}" (${Buffer.byteLength(text)} bytes)`);
        sendJson(reply, result.created ? 201 : 200, { name, version: result.version, ...(result.id === undefined ? {} : { id: result.id }) }, { ETag: `"${result.version}"` });
        options.onChange?.(context.space, { kind: 'saved', name, version: result.version, id: result.id });
    }

    /** The answer to a refused delete, rename or duplicate. */
    function refused(context: RequestContext, name: string, result: Exclude<ChangeResult, { ok: true }>, doing: 'delete' | 'rename' | 'duplicate') : void {
        const done = { delete: 'deleted', rename: 'renamed', duplicate: 'duplicated' }[doing];
        if (result.why === 'missing') {
            return sendJson(context.reply, 404, { error: 'No such dashboard.' });
        }
        if (result.why === 'taken') {
            return sendJson(context.reply, 409, { error: `Not ${done}: that name is taken.` });
        }

        log(`dashboards: "${context.client?.name}" could not ${doing} "${name}": it was changed since`);
        sendJson(context.reply, 412, { error: `Not ${done}: it was changed since.`, version: result.current });
    }

    async function remove(context: RequestContext) : Promise<void> {
        const store = storeFor(context.space);
        const name = nameIn(context);
        const version = versionIn(context);
        if (version === undefined) {
            return sendJson(context.reply, 428, { error: 'Say which version is deleted (If-Match).' });
        }

        const result = await store.remove(name, version);
        if (!result.ok) {
            return refused(context, name, result, 'delete');
        }

        log(`dashboards: "${context.client?.name}" deleted "${name}"`);
        sendJson(context.reply, 200, {});
        options.onChange?.(context.space, { kind: 'deleted', name, id: result.id });
    }

    /** Brings a dashboard to the current schema version, as the app would on its next save (A-12). */
    async function migrate(context: RequestContext) : Promise<void> {
        const store = storeFor(context.space);
        const name = decodeURIComponent(context.url.pathname.slice(PREFIX.length, -MIGRATE.length));
        const version = versionIn(context);
        if (version === undefined) {
            return sendJson(context.reply, 428, { error: 'Say which version is migrated (If-Match).' });
        }

        const found = await store.read(name);
        if (!found) {
            return sendJson(context.reply, 404, { error: 'No such dashboard.' });
        }
        if (found.version !== version) {
            return sendJson(context.reply, 412, { error: 'Not migrated: it was changed since.', version: found.version });
        }

        const migrated = migrateDashboardText(found.text);
        if (!migrated.ok) {
            return sendJson(context.reply, 422, { error: 'Not migrated: the dashboard cannot be read in the current format.', issues: migrated.issues.slice(0, MAX_ISSUES) });
        }
        if (migrated.text === found.text) {
            return sendJson(context.reply, 200, { name, version: found.version, from: migrated.from, to: migrated.to });
        }

        const result = await store.save(name, migrated.text, { version });
        if (!result.ok) {
            return sendJson(context.reply, 412, { error: 'Not migrated: it was changed since.', version: result.current });
        }

        log(`dashboards: "${context.client?.name}" migrated "${name}" from schema version ${migrated.from} to ${migrated.to}`);
        sendJson(context.reply, 200, { name, version: result.version, from: migrated.from, to: migrated.to });
        options.onChange?.(context.space, { kind: 'saved', name, version: result.version, id: found.id });
    }

    /** A rename, or a copy under a new name (CS-7), of the version the client had. */
    async function renameOrDuplicate(context: RequestContext, doing: 'rename' | 'duplicate') : Promise<void> {
        const store = storeFor(context.space);
        const suffix = doing === 'rename' ? RENAME : DUPLICATE;
        const name = decodeURIComponent(context.url.pathname.slice(PREFIX.length, -suffix.length));
        const version = versionIn(context);
        if (version === undefined) {
            return sendJson(context.reply, 428, { error: `Say which version is ${doing === 'rename' ? 'renamed' : 'duplicated'} (If-Match).` });
        }

        const body = readJson(context.request) as { to?: unknown } | undefined;
        if (typeof body?.to !== 'string') {
            return sendJson(context.reply, 400, { error: 'The new name is needed ("to").' });
        }

        let result;
        try {
            result = doing === 'rename' ? await store.rename(name, body.to, version) : await store.duplicate(name, body.to, version);
        } catch {
            return sendJson(context.reply, 400, { error: BAD_NAME });
        }
        if (!result.ok) {
            return refused(context, name, result, doing);
        }

        log(`dashboards: "${context.client?.name}" ${doing === 'rename' ? 'renamed' : 'duplicated'} "${name}" ${doing === 'rename' ? 'to' : 'as'} "${body.to}"`);
        const id = result.id === undefined ? {} : { id: result.id };

        if (doing === 'rename') {
            sendJson(context.reply, 200, { name: body.to, ...id });
            options.onChange?.(context.space, { kind: 'renamed', from: name, to: body.to, id: result.id });

            return;
        }

        sendJson(context.reply, 201, { name: body.to, version, ...id });
    }

    return {
        name: 'dashboards',
        routes: [
            { method: 'GET', path: '/api/dashboards', permission: 'dashboards.read', handle: async ({ reply, space }) => sendJson(reply, 200, { dashboards: await storeFor(space).list() }) },
            {
                method: 'GET',
                path: PREFIX,
                permission: 'dashboards.read',
                async handle(context) {
                    const found = await storeFor(context.space).read(nameIn(context));
                    if (!found) {
                        return sendJson(context.reply, 404, { error: 'No such dashboard.' });
                    }

                    context.reply.code(200).headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ETag: `"${found.version}"`, ...(found.id === undefined ? {} : { [DASHBOARD_ID_HEADER]: found.id }) }).send(found.text);
                },
            },
            { method: 'PUT', path: PREFIX, permission: 'dashboards.write', bodyLimit: MAX_DASHBOARD_BYTES, handle: save },
            // Admin tasks: the admin page, and the apps' Settings → Dashboards (the owner, 2026-11-06; a browser's only since 2026-10-16 before).
            { method: 'DELETE', path: PREFIX, permission: 'dashboards.admin', handle: remove },
            {
                method: 'POST',
                path: PREFIX,
                permission: 'dashboards.admin',
                handle: (context) => {
                    const { pathname } = context.url;
                    if (pathname.endsWith(RENAME)) {
                        return renameOrDuplicate(context, 'rename');
                    }
                    if (pathname.endsWith(DUPLICATE)) {
                        return renameOrDuplicate(context, 'duplicate');
                    }

                    return pathname.endsWith(MIGRATE) ? migrate(context) : sendJson(context.reply, 404, { error: 'not found' });
                },
            },
        ],
    };
}

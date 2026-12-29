import type { ServerKind } from './config.ts';
import type { RequestContext, ServiceModule } from './http_service.ts';
import { sendJson } from './responses.ts';

// `GET /api/server` (docs/specs/casa-server.md CS-3): what this server is and offers, so that the app
// shows what applies before and after it is paired. Public: it says nothing a paired device could
// not see, and the app asks before it pairs. tilez-pico (the Pico store) answers the same request.

/**
 * `updates`: tilez-cloud's releases of the app (app-updates AU-15). `presence`: tilez-hub takes an
 * app's word of what it shows (hub-usability.md HB-18), which an older hub does not.
 */
export type ServerOffer = 'dashboards' | 'admin' | 'secrets' | 'drivers' | 'bridge' | 'services' | 'updates' | 'logging' | 'presence';
/**
 * How a device gets in: a pairing code, none (open pairing), or tilez-hub's PIN (hub-pairing HP-12),
 * which goes where a code does; on tilez-cloud, an account too (cloud-accounts.md). `password`, a
 * user's name and password, was tilez-hub's with local users until 2026-11-13 (CS-19).
 */
export type SignInMethod = 'code' | 'open' | 'pin' | 'password' | 'account';

export interface ServerInfo {
    kind: ServerKind | 'tilez-pico';
    version: string;
    offers: ServerOffer[];
    signIn: SignInMethod[];
    /** tilez-hub's name, as it announces itself on the home network (hub-usability.md HB-11, HB-15). */
    name?: string;
}

/** What the modules mounted offer: each by its name, but the admin page, which is the app's, over the dashboards. */
export function offersOf(moduleNames: readonly string[]) : ServerOffer[] {
    const has = (name: string) : boolean => moduleNames.includes(name);
    const offers: ServerOffer[] = [];
    if (has('dashboards')) {
        offers.push('dashboards');
    }
    if (has('dashboards') && has('app')) {
        offers.push('admin');
    }
    for (const offer of ['secrets', 'drivers', 'bridge', 'services', 'updates', 'logging', 'presence'] as const) {
        if (has(offer)) {
            offers.push(offer);
        }
    }

    return offers;
}

/**
 * `modules` is read at each request, so that it may hold this module too. `signIn` too, where it is a
 * function: tilez-hub's admin changes how devices pair while it runs (hub-pairing HP-6). `name`:
 * tilez-hub's, which it announces on the home network anyway.
 */
export function createServerInfoModule(kind: ServerKind, version: string, signIn: readonly SignInMethod[] | ((context: RequestContext) => SignInMethod[]), modules: readonly ServiceModule[], name?: string) : ServiceModule {
    return {
        name: 'server',
        routes: [
            {
                method: 'GET',
                path: '/api/server',
                permission: 'public',
                handle: (context) => {
                    const info: ServerInfo = { kind, version, offers: offersOf(modules.map((module) => module.name)), signIn: typeof signIn === 'function' ? signIn(context) : [...signIn], ...(name ? { name } : {}) };
                    sendJson(context.reply, 200, info);
                },
            },
        ],
    };
}

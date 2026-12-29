import { browserName } from '../pairing/browser_name.ts';
import type { PairingStore } from '../pairing/pairing_store.ts';
import { ADMIN_SIGN_IN_PAGE } from '../pairing/pairing_pages.ts';
import type { ServiceModule } from '../service/http_service.ts';
import { createRateLimit } from '../service/rate_limit.ts';
import { readJson, redirect, sendHtml, sendJson } from '../service/responses.ts';
import { sessionCookie } from '../service/session.ts';
import { AdminPasswordError, type AdminStore } from './admin_store.ts';

// tilez-hub's one admin password (docs/specs/hub-pairing.md HP-1 to HP-5): set, changed and removed
// on the admin page; a browser signs in with it on /signin, which pairs it if it was not, and is let
// into the admin tasks for 30 days from its last use. Without a password, every paired browser is,
// and the admin page asks for one (HP-4). The service core checks the admin tasks against the store
// (http_service.ts `admin`).

/** Sign-in attempts per address, and in all, per window: as pairing codes (pairing_module.ts). */
const ATTEMPTS_PER_ADDRESS = 10;
const ATTEMPTS_IN_ALL = 100;
const ATTEMPT_WINDOW_MS = 10 * 60_000;

/** The page asked for after signing in: a path of this server only, else the admin page. */
const nextOf = (url: URL) : string => {
    const next = url.searchParams.get('next') ?? '';

    return /^\/(?![/\\])/.test(next) ? next : '/admin';
};

export function createAdminModule(admin: AdminStore, pairing: PairingStore, log: (message: string) => void) : ServiceModule {
    const perAddress = createRateLimit(ATTEMPTS_PER_ADDRESS, ATTEMPT_WINDOW_MS);
    const inAll = createRateLimit(ATTEMPTS_IN_ALL, ATTEMPT_WINDOW_MS);

    return {
        name: 'admin',
        routes: [
            {
                method: 'GET',
                path: '/signin',
                permission: 'public',
                handle({ reply, url, client }) {
                    // Nothing to sign in to without a password; signed in already: on to the page asked for.
                    if (!admin.hasPassword() || (client && admin.hasSession(client.id))) {
                        return void redirect(reply, nextOf(url));
                    }

                    sendHtml(reply, ADMIN_SIGN_IN_PAGE);
                },
            },
            {
                // In a browser only: the pages of this server send an Origin, which the service checks.
                method: 'POST',
                path: '/api/admin/signin',
                permission: 'public',
                async handle({ request, reply, client, remoteAddress }) {
                    if (!perAddress.take(remoteAddress) || !inAll.take('all')) {
                        log(`admin: too many sign-in attempts (${remoteAddress})`);

                        return sendJson(reply, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
                    }

                    const body = readJson(request) as { password?: unknown; name?: unknown } | undefined;

                    if (typeof body?.password !== 'string') {
                        return sendJson(reply, 400, { error: 'The admin password is needed.' });
                    }

                    if (!admin.hasPassword()) {
                        return sendJson(reply, 409, { error: 'This hub has no admin password: every browser that joined it can open its admin page.' });
                    }

                    if (!(await admin.verify(body.password))) {
                        log(`admin: a wrong admin password (${remoteAddress})`);

                        return sendJson(reply, 403, { error: 'That password is wrong.' });
                    }

                    // A browser that was not paired is paired by signing in (HP-3).
                    const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name : browserName(request.headers['user-agent']);
                    const paired = client ? undefined : await pairing.pairWithoutCode(name, new Date(), 'browser');
                    const signedIn = client ?? paired?.client;

                    if (!signedIn) {
                        return sendJson(reply, 500, { error: 'internal error' });
                    }

                    admin.startSession(signedIn.id);
                    log(`admin: "${signedIn.name}" signed in as the admin${paired ? ', and was paired' : ''} (${signedIn.id}, ${remoteAddress})`);
                    sendJson(reply, 200, {}, paired ? { 'Set-Cookie': sessionCookie(paired.token) } : {});
                },
            },
            {
                // Ends the admin session, not the pairing (HP-3).
                method: 'POST',
                path: '/api/admin/signout',
                permission: 'app',
                handle({ reply, client }) {
                    if (client) {
                        admin.endSession(client.id);
                        log(`admin: "${client.name}" signed out as the admin`);
                    }

                    sendJson(reply, 200, {});
                },
            },
            {
                // What the admin page needs to know first: whether there is a password, and whether this browser may go in.
                method: 'GET',
                path: '/api/admin',
                permission: 'app',
                handle({ reply, client }) {
                    const hasPassword = admin.hasPassword();

                    sendJson(reply, 200, { hasPassword, signedIn: client !== null && (!hasPassword || admin.hasSession(client.id)) });
                },
            },
            {
                // Sets, changes or removes the password (HP-5): { current?, password: string | null }. An admin task.
                method: 'POST',
                path: '/api/admin/password',
                permission: 'devices.admin',
                browserOnly: true,
                async handle({ request, reply, client }) {
                    const body = readJson(request) as { current?: unknown; password?: unknown } | undefined;

                    if (body?.password !== null && typeof body?.password !== 'string') {
                        return sendJson(reply, 400, { error: 'A new password, or null to remove it, is needed.' });
                    }

                    if (admin.hasPassword() && (typeof body.current !== 'string' || !(await admin.verify(body.current)))) {
                        return sendJson(reply, 403, { error: 'The current password is wrong.' });
                    }

                    if (body.password === null || body.password === '') {
                        admin.removePassword();
                        log(`admin: "${client?.name}" removed the admin password`);

                        return sendJson(reply, 200, { hasPassword: false });
                    }

                    try {
                        await admin.setPassword(body.password);
                    } catch (error) {
                        if (error instanceof AdminPasswordError) {
                            return sendJson(reply, 400, { error: error.message });
                        }

                        throw error;
                    }

                    // Whoever knew the old one is signed out; this browser stays in.
                    admin.endSessions(client?.id);

                    if (client) {
                        admin.startSession(client.id);
                    }

                    log(`admin: "${client?.name}" set the admin password`);
                    sendJson(reply, 200, { hasPassword: true });
                },
            },
        ],
    };
}

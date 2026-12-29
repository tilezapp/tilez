import type { RequestContext, Route, ServiceModule } from '../service/http_service.ts';
import { createRateLimit } from '../service/rate_limit.ts';
import { readJson, redirect, sendHtml, sendJson } from '../service/responses.ts';
import { HOME_SPACE, isRole } from '../service/permissions.ts';
import { clearedSessionCookie, sessionCookie } from '../service/session.ts';
import { browserName } from './browser_name.ts';
import { pairPage } from './pairing_pages.ts';
import { isPairingMode, isPin, newPin, type PairingMode, type PairingSettingsStore } from './pairing_settings.ts';
import { type ClientPresence, type PairedClient, type PairingStore } from './pairing_store.ts';
import { createPinGuard, type PinGuard } from './pin_guard.ts';

// Pairing as a module of the service: the pages and the API that pair browsers and the native apps,
// list them, make codes for more and revoke them. The service core checks every other module's
// routes against the same store. A browser gets its token as an HttpOnly cookie, which its page's
// scripts cannot read; an app gets it in the answer, keeps it in its own storage and sends it as
// `Authorization: Bearer` (Phase 3 E3). On tilez-hub the admin sets how devices pair: openly, with a
// PIN, or with temporary codes (docs/specs/hub-pairing.md HP-6 to HP-9).

/** Pairing attempts per browser address, and in all, per window: a code has 40 bits and lives ten minutes. */
const ATTEMPTS_PER_ADDRESS = 10;
const ATTEMPTS_IN_ALL = 100;
const ATTEMPT_WINDOW_MS = 10 * 60_000;

export interface PairingOptions {
    /** The PIN's guard (HP-9), shared with the hub's displays, which join with the PIN too (displays.md DY-12); else one of its own. */
    pins?: PinGuard;
    /**
     * How devices pair, as tilez-hub's admin sets it (HP-6), read at each request. Without it, with
     * temporary codes only (tilez-cloud).
     */
    settings?: PairingSettingsStore;
    /** Browsers may pair (the pairing page, `/api/pair`); false on tilez-cloud, where only apps do (cloud-accounts AC-25). */
    browsers?: boolean;
    /**
     * Devices may be in the server's own space, `home`. False on tilez-cloud, where `home` is retired
     * (cloud-accounts AC-26): a code that names no home, made before, pairs nobody.
     */
    homeSpace?: boolean;
    /** Devices are admins or readers (casa-server CS-24); not on tilez-hub, where every paired device may do everything (HP-1). */
    roles?: boolean;
    /** Whether the hub has an admin password, for the pairing page's way to sign in with it (HP-3). */
    hasAdminPassword?: () => boolean;
    /** tilez-hub's: whether each device is online, and what it shows (hub-usability.md HB-18), listed with it. */
    presence?: (id: string) => ClientPresence;
}

export function createPairingModule(store: PairingStore, log: (message: string) => void, options: PairingOptions = {}) : ServiceModule {
    const { settings, browsers = true, homeSpace = true, roles = true, hasAdminPassword = () => false, presence, pins = createPinGuard() } = options;
    const modeOf = () : PairingMode => settings?.get().mode ?? 'code';
    const perAddress = createRateLimit(ATTEMPTS_PER_ADDRESS, ATTEMPT_WINDOW_MS);
    const inAll = createRateLimit(ATTEMPTS_IN_ALL, ATTEMPT_WINDOW_MS);
    /** The devices of a space (tilez-cloud's spaces, cloud-spaces SP-1): on tilez-hub, and in tilez-cloud's first space, those with none. */
    const inSpace = async (space: string) : Promise<PairedClient[]> => (await store.clients()).filter((entry) => (entry.space ?? HOME_SPACE) === space);

    /** A device as the admin page lists it; every one an admin where devices have no roles. */
    const listed = (client: PairedClient) : PairedClient => (roles ? client : { ...client, role: 'admin' });
    /** As the admin page's list of them has it: with whether it is online, and what it shows, where the server knows. */
    const withPresence = (client: PairedClient) : PairedClient & Partial<ClientPresence> => ({ ...listed(client), ...presence?.(client.id) });

    async function pair(context: RequestContext, kind: 'browser' | 'app' = 'browser') : Promise<void> {
        const { request, reply, remoteAddress } = context;

        if (kind === 'app' && request.headers.origin !== undefined) {
            // A page would get the token in the answer, where its scripts can read it; browsers pair with a cookie.
            return sendJson(reply, 403, { error: 'This is for the Tilez apps; a browser pairs at /pair.' });
        }

        if (!perAddress.take(remoteAddress) || !inAll.take('all')) {
            log(`pairing: too many attempts (${remoteAddress})`);

            return sendJson(reply, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        }

        const body = readJson(request) as { code?: unknown; name?: unknown } | undefined;

        if (typeof body?.name !== 'string' || (body.code !== undefined && typeof body.code !== 'string')) {
            return sendJson(reply, 400, { error: 'A name is needed, and a code if this hub asks for one.' });
        }

        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const current = settings?.get() ?? { mode: 'code' as const };

        // Open pairing: an app is paired without a code, as a browser is when it opens a page.
        if (current.mode === 'open' && kind === 'app' && code === '') {
            const paired = await store.pairWithoutCode(body.name, new Date(), 'app');

            log(`pairing: paired the app "${paired.client.name}" without a code (open pairing; ${paired.client.id}, ${remoteAddress})`);

            return sendJson(reply, 200, { client: paired.client, token: paired.token });
        }

        if (code === '') {
            return sendJson(reply, 400, { error: current.mode === 'pin' ? 'This hub needs its PIN: ask whoever runs it.' : 'This hub needs a code: ask whoever runs it for one.' });
        }

        const now = Date.now();
        const isPinMode = current.mode === 'pin' && current.pin !== undefined;

        if (isPinMode && pins.isBlocked(remoteAddress, now)) {
            log(`pairing: too many wrong PINs (${remoteAddress})`);

            return sendJson(reply, 429, { error: 'Too many wrong PINs. Wait an hour and try again.' });
        }

        // The PIN, or a temporary code, which works in every mode (HP-8).
        const paired = isPinMode && pins.matches(code, current.pin ?? '')
            ? await store.pairWithoutCode(body.name, new Date(now), kind)
            : await store.pair(code, body.name, new Date(now), kind);

        if (!paired) {
            if (isPinMode) {
                pins.noteWrong(remoteAddress, now);
            }

            log(`pairing: a wrong or expired ${isPinMode ? 'PIN or code' : 'code'} (${remoteAddress})`);

            return sendJson(reply, 403, { error: isPinMode ? 'That PIN is wrong.' : 'That code is wrong or has expired.' });
        }

        if (!homeSpace && paired.client.space === undefined) {
            await store.revoke(paired.client.id);
            log(`pairing: refused "${paired.client.name}", whose code named no home: this server keeps none of its own (${remoteAddress})`);

            return sendJson(reply, 403, { error: 'That code is for no home. Ask for a new code in the home you want to join, or sign in with your account.' });
        }

        log(`pairing: paired ${kind === 'app' ? 'the app ' : ''}"${paired.client.name}" (${paired.client.id}, ${remoteAddress})`);

        if (kind === 'app') {
            return sendJson(reply, 200, { client: paired.client, token: paired.token });
        }

        sendJson(reply, 200, { client: paired.client }, { 'Set-Cookie': sessionCookie(paired.token) });
    }

    /** What the admin page shows of pairing (HP-8, HP-9): the PIN too, as it is meant to be passed on. */
    function pairingOf(now: number) : { mode: PairingMode; pin?: string; wrongPins: number } | undefined {
        if (!settings) {
            return undefined;
        }

        const current = settings.get();

        return { mode: current.mode, ...(current.pin === undefined ? {} : { pin: current.pin }), wrongPins: pins.wrongInLastDay(now) };
    }

    // A browser pairs with a code on the pairing page; not on tilez-cloud (cloud-accounts AC-25).
    const browserRoutes: Route[] = [
        {
            method: 'GET',
            path: '/pair',
            permission: 'public',
            handle({ reply, client, url }) {
                if (client || modeOf() === 'open') {
                    // Paired already: on to the page asked for (only a path of this server), as the page does after pairing.
                    const next = url.searchParams.get('next') ?? '';

                    return void redirect(reply, /^\/(?![/\\])/.test(next) ? next : '/');
                }

                sendHtml(reply, pairPage(modeOf() === 'pin' ? 'pin' : 'code', hasAdminPassword()));
            },
        },
        { method: 'POST', path: '/api/pair', permission: 'public', handle: (context) => pair(context) },
        // An iPad's Safari presents itself as a Mac, so the hub named it "Safari on Mac" as it joined
        // without a code; its page, which can tell, says so at its start. Only the name the hub made is
        // changed, and only to the same with "iPad" (the Mac's results, 2026-12-16-hub-presence).
        {
            method: 'POST',
            path: '/api/session/ipad',
            permission: 'app',
            browserOnly: true,
            async handle({ request, reply, client }) {
                if (!client) {
                    return sendJson(reply, 401, { error: 'This browser has not joined this hub.' });
                }

                const userAgent = request.headers['user-agent'];
                const named = browserName(userAgent);
                const asIPad = browserName(userAgent, { isIPad: true });

                if (client.name !== named || asIPad === named) {
                    return sendJson(reply, 200, { client: listed(client) });
                }

                await store.setName(client.id, asIPad);
                log(`pairing: "${named}" is an iPad: named "${asIPad}" (${client.id})`);
                sendJson(reply, 200, { client: listed({ ...client, name: asIPad }) });
            },
        },
    ];

    // Setting how devices pair: tilez-hub's admin page (HP-6, HP-8).
    const settingsRoutes: Route[] = settings ? [
        {
            method: 'PUT',
            path: '/api/pairing',
            permission: 'devices.admin',
            browserOnly: true,
            handle({ request, reply, client }) {
                const body = readJson(request) as { mode?: unknown; pin?: unknown; newPin?: unknown } | undefined;

                if (!isPairingMode(body?.mode)) {
                    return sendJson(reply, 400, { error: 'The pairing mode is "open", "pin" or "code".' });
                }

                if (body.pin !== undefined && !isPin(body.pin)) {
                    return sendJson(reply, 400, { error: 'A PIN has 6 digits.' });
                }

                // The PIN is kept when the mode changes, so that switching back does not change it.
                const before = settings.get().pin;
                const pin = isPin(body.pin) ? body.pin : body.newPin === true || (body.mode === 'pin' && before === undefined) ? newPin() : before;

                settings.set({ mode: body.mode, ...(pin === undefined ? {} : { pin }) });
                log(`pairing: "${client?.name}" set pairing to ${body.mode}${pin !== before ? ', with a new PIN' : ''}`);
                sendJson(reply, 200, { pairing: pairingOf(Date.now()) });
            },
        },
    ] : [];

    // A device's role (casa-server CS-24, S2): POST /api/clients/<id>/role { "role": "admin" | "reader" }.
    const roleRoutes: Route[] = roles ? [
        {
            method: 'POST',
            path: '/api/clients/',
            permission: 'devices.admin',
            browserOnly: true,
            async handle({ request, reply, url, client, space }) {
                const match = /^\/api\/clients\/([^/]+)\/role$/.exec(url.pathname);

                if (!match) {
                    return sendJson(reply, 404, { error: 'not found' });
                }

                const id = decodeURIComponent(match[1] ?? '');
                const body = readJson(request) as { role?: unknown } | undefined;

                if (!isRole(body?.role)) {
                    return sendJson(reply, 400, { error: 'The role is "admin" or "reader".' });
                }

                // So that the last admin cannot lock everyone out: another admin changes this one.
                if (id === client?.id) {
                    return sendJson(reply, 409, { error: 'A device cannot change its own role. Another admin can, or pair a new device with a code.' });
                }

                if (!(await inSpace(space)).some((entry) => entry.id === id) || !(await store.setRole(id, body.role))) {
                    return sendJson(reply, 404, { error: 'No such browser or app.' });
                }

                log(`pairing: "${client?.name}" made ${id} ${body.role === 'admin' ? 'an admin' : 'a reader'}`);

                const changed = (await store.clients()).find((entry) => entry.id === id);

                sendJson(reply, 200, { client: changed ? listed(changed) : undefined });
            },
        },
    ] : [];

    return {
        name: 'pairing',
        routes: [
            ...(browsers ? browserRoutes : []),
            // The native apps: no Origin, no cookie; the token comes back in the answer.
            { method: 'POST', path: '/api/apps/pair', permission: 'public', forApps: true, handle: (context) => pair(context, 'app') },
            {
                method: 'GET',
                path: '/api/session',
                permission: 'public',
                handle: ({ reply, client }) => sendJson(reply, 200, client ? { paired: true, client: listed(client) } : { paired: false }),
            },
            // The paired browsers and apps are on the app's admin page now (docs/specs/server-admin.md, A-6).
            {
                method: 'GET',
                path: '/clients',
                permission: 'app',
                handle: ({ reply }) => void redirect(reply, '/admin'),
            },
            {
                method: 'GET',
                path: '/api/clients',
                permission: 'devices.admin',
                // An admin task: the admin page, in a browser (the owner, 2026-10-16).
                browserOnly: true,
                handle: async (context) => {
                    const pairing = pairingOf(Date.now());

                    sendJson(context.reply, 200, { clients: (await inSpace(context.space)).map(withPresence), self: context.client?.id, roles, ...(pairing ? { pairing } : {}) });
                },
            },
            {
                method: 'POST',
                path: '/api/codes',
                permission: 'devices.admin',
                // An admin task: the admin page, in a browser (the owner, 2026-10-16).
                browserOnly: true,
                async handle({ reply, client, space }) {
                    // A device paired with it joins the space of the device that made it.
                    const { code, expires } = await store.createCode(new Date(), space === HOME_SPACE ? undefined : space);

                    log(`pairing: "${client?.name}" made a pairing code`);
                    sendJson(reply, 200, { code, expires: expires.toISOString() });
                },
            },
            {
                method: 'DELETE',
                path: '/api/clients/',
                permission: 'devices.admin',
                // An admin task: the admin page, in a browser (the owner, 2026-10-16).
                browserOnly: true,
                async handle({ reply, url, client, space }) {
                    const id = decodeURIComponent(url.pathname.slice('/api/clients/'.length));

                    if (!(await inSpace(space)).some((entry) => entry.id === id) || !(await store.revoke(id))) {
                        return sendJson(reply, 404, { error: 'No such browser.' });
                    }

                    log(`pairing: "${client?.name}" revoked ${id}`);
                    sendJson(reply, 200, {}, id === client?.id ? { 'Set-Cookie': clearedSessionCookie() } : {});
                },
            },
            ...settingsRoutes,
            ...roleRoutes,
        ],
    };
}

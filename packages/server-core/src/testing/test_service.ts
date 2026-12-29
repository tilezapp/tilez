import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { IpRange } from '@tilez/util';
import { createAdminModule } from '../admin/admin_module.ts';
import { createAdminStore, type AdminStore } from '../admin/admin_store.ts';
import { createAppModule } from '../app/app_module.ts';
import { createDashboardStore, type DashboardStore } from '../dashboards/dashboard_store.ts';
import { createDashboardsModule, type DashboardChange } from '../dashboards/dashboards_module.ts';
import { createPairingModule } from '../pairing/pairing_module.ts';
import { createPairingSettingsStore, type PairingSettingsStore } from '../pairing/pairing_settings.ts';
import { createPairingStore, type ClientPresence, type PairingStore } from '../pairing/pairing_store.ts';
import type { ServerKind } from '../service/config.ts';
import { createService, type Service, type ServiceModule, type ServiceOptions } from '../service/http_service.ts';
import { createServerInfoModule } from '../service/server_info_module.ts';

// A whole service on a free port, as a server's main.ts puts it together, with a temporary data folder
// and a stand-in app bundle. For the tests of the servers' modules too (@tilez/server-core/testing).

export interface TestService {
    service: Service;
    pairing: PairingStore;
    /** tilez-hub's pairing settings and admin password (hub-pairing.md); a hub's only. */
    pairingSettings: PairingSettingsStore;
    admin: AdminStore;
    port: number;
    origin: string;
    dataDir: string;
    logged: string[];
    /** One request; `cookie` is a session token. */
    /**
     * `body` is sent as JSON, `text` as it is, `bytes` as `application/octet-stream`; `bearer` as
     * `Authorization: Bearer`, as the apps do. The answer's `raw` is its bytes, `body` their text.
     */
    request(pathname: string, options?: { method?: string; token?: string; bearer?: string; origin?: string; body?: unknown; text?: string; bytes?: Uint8Array; accept?: string; headers?: Record<string, string> }) : Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; raw: Buffer }>;
    /** Pairs a browser through the API and returns its session token. */
    pairBrowser(name?: string) : Promise<string>;
    close() : Promise<void>;
}

/** What a server's own modules are made from. */
export interface TestServiceParts {
    env: Record<string, string>;
    pairing: PairingStore;
    /** The dashboards of the server's own space, as its main.ts makes them. */
    dashboards: DashboardStore;
    /** The data folder the stores keep their files in. */
    dataDir: string;
    /** tilez-hub's pairing mode, as its admin sets it (hub-pairing HP-6): for its displays, which join by it (displays.md DY-12). */
    pairingSettings: PairingSettingsStore;
    log: (message: string) => void;
}

/** The stores the servers share, as a server's tests may give them (tilez-cloud's on Azure). */
export interface SharedStores {
    pairing: PairingStore;
    dashboards: DashboardStore;
}

export interface TestServiceOptions {
    /** tilez-hub unless said. */
    kind?: ServerKind;
    env?: Record<string, string>;
    proxy?: { addresses: IpRange[]; homeNetwork?: boolean };
    /**
     * tilez-hub's pairing, as its admin sets it (hub-pairing HP-6): `true` open, else with temporary
     * codes; the test may change it through `pairingSettings`. Ignored for tilez-cloud, which pairs with codes.
     */
    openPairing?: boolean;
    /** The name the server says it has (`GET /api/server`), as tilez-hub's announcement gives it. */
    name?: string;
    /** Devices are admins or readers (casa-server CS-24): tilez-cloud's, and not a hub's unless said, for the tests of roles. */
    roles?: boolean;
    /** A server's own modules, mounted after the dashboards and before the app, as its main.ts does. */
    modules?: (parts: TestServiceParts) => ServiceModule[] | Promise<ServiceModule[]>;
    /** The bundle for every browser, as tilez-cloud serves it (app_module.ts). */
    publicApp?: boolean;
    /** Paired browsers (http_service.ts `pairedBrowsers`, the pairing module's `browsers`); none on tilez-cloud. */
    pairedBrowsers?: boolean;
    /** The server's own space, `home` (http_service.ts `homeSpace`, the pairing module's); retired on tilez-cloud. */
    homeSpace?: boolean;
    /** A store per space, as a server's main.ts makes them (tilez-cloud's homes); else the one `dashboards` for all. */
    dashboardsFor?: (parts: TestServiceParts) => (space: string) => DashboardStore;
    /** Another way a browser is known (http_service.ts `principal`): tilez-cloud's site admins. */
    principal?: (parts: TestServiceParts) => NonNullable<ServiceOptions['principal']>;
    /** Who knows the keys of the `releases` routes (http_service.ts `releaseKeys`). */
    releaseKeys?: (parts: TestServiceParts) => NonNullable<ServiceOptions['releaseKeys']>;
    /** Other kinds of the shared stores than the data folder's files; those not given stay files. */
    stores?: (dataDir: string) => Promise<Partial<SharedStores>>;
    /** tilez-hub's: whether each device is online and what it shows, for the list of them (pairing module's `presence`). */
    presence?: (id: string) => ClientPresence;
    /** tilez-hub's: a dashboard saved, renamed or deleted (the dashboards module's `onChange`). */
    onDashboardChange?: (space: string, change: DashboardChange) => void;
}

export async function startTestService(options: TestServiceOptions = {}) : Promise<TestService> {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'casa-service-'));
    const webRoot = path.join(dataDir, 'www');
    await mkdir(path.join(webRoot, 'sandbox'), { recursive: true });
    await mkdir(path.join(webRoot, 'assets'), { recursive: true });
    await writeFile(path.join(webRoot, 'index.html'), '<!doctype html><head><title>Tilez</title></head>');
    await writeFile(path.join(webRoot, 'sandbox', 'driver_worker-AbCd1234.js'), 'self.onmessage = () => {};');
    await writeFile(path.join(webRoot, 'assets', 'index-AbCd1234.js'), 'console.log(1);');
    await writeFile(path.join(dataDir, 'secret.txt'), 'outside the bundle');

    const logged: string[] = [];
    const log = (message: string) : void => {
        logged.push(message);
    };
    const given = (await options.stores?.(path.join(dataDir, 'data'))) ?? {};
    const pairing = given.pairing ?? createPairingStore(path.join(dataDir, 'data'));
    const dashboards = given.dashboards ?? createDashboardStore(path.join(dataDir, 'data'));
    const pairingSettings = createPairingSettingsStore(path.join(dataDir, 'data'));
    const admin = createAdminStore(path.join(dataDir, 'data'));
    const kind = options.kind ?? 'tilez-hub';
    const isHub = kind === 'tilez-hub';
    const roles = options.roles ?? !isHub;

    if (isHub) {
        pairingSettings.set({ mode: options.openPairing === true ? 'open' : 'code' });
    }

    const parts: TestServiceParts = { env: options.env ?? {}, pairing, dashboards, dataDir: path.join(dataDir, 'data'), pairingSettings, log };
    const modules: ServiceModule[] = [
        createPairingModule(pairing, log, {
            ...(isHub ? { settings: pairingSettings, hasAdminPassword: () => admin.hasPassword() } : {}),
            ...(options.presence ? { presence: options.presence } : {}),
            roles,
            browsers: options.pairedBrowsers ?? true,
            homeSpace: options.homeSpace ?? true,
        }),
        ...(isHub ? [createAdminModule(admin, pairing, log)] : []),
        createDashboardsModule(options.dashboardsFor?.(parts) ?? (() => dashboards), log, options.onDashboardChange ? { onChange: options.onDashboardChange } : {}),
        ...((await options.modules?.(parts)) ?? []),
        createAppModule(webRoot, { isPublic: options.publicApp ?? false }),
    ];
    modules.unshift(createServerInfoModule(kind, 'test', () => [isHub ? pairingSettings.get().mode : 'code'], modules, options.name));
    const service = createService({
        pairing,
        modules,
        proxy: options.proxy ?? null,
        openPairing: () => isHub && pairingSettings.get().mode === 'open',
        pairedBrowsers: options.pairedBrowsers ?? true,
        homeSpace: options.homeSpace ?? true,
        roles,
        ...(isHub ? { admin } : {}),
        ...(options.releaseKeys ? { releaseKeys: options.releaseKeys(parts) } : {}),
        ...(options.principal ? { principal: options.principal(parts) } : {}),
        log,
    });
    const port = await service.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${port}`;

    const request: TestService['request'] = (pathname, { method = 'GET', token, bearer, origin: requestOrigin, body, text, bytes, accept, headers: extra = {} } = {}) =>
        new Promise((resolve, reject) => {
            const headers: Record<string, string> = { ...extra };
            if (token) {
                headers.Cookie = `casa_session=${token}`;
            }
            if (bearer) {
                headers.Authorization = `Bearer ${bearer}`;
            }
            if (requestOrigin) {
                headers.Origin = requestOrigin;
            }
            if (accept) {
                headers.Accept = accept;
            }
            if (body !== undefined) {
                headers['Content-Type'] = 'application/json';
            }
            if (bytes !== undefined) {
                headers['Content-Type'] = 'application/octet-stream';
            }
            const outgoing = http.request(`${origin}${pathname}`, { method, headers }, (response) => {
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.on('end', () => {
                    const raw = Buffer.concat(chunks);
                    resolve({ status: response.statusCode ?? 0, headers: response.headers, body: raw.toString('utf8'), raw });
                });
            });
            outgoing.on('error', reject);
            outgoing.end(bytes ?? text ?? (body === undefined ? undefined : JSON.stringify(body)));
        });

    return {
        service,
        pairing,
        pairingSettings,
        admin,
        port,
        origin,
        dataDir: path.join(dataDir, 'data'),
        logged,
        request,
        async pairBrowser(name = 'Test browser') {
            const { code } = await pairing.createCode();
            const answer = await request('/api/pair', { method: 'POST', origin, body: { code, name } });
            const cookie = String(answer.headers['set-cookie']?.[0] ?? '');
            const token = /casa_session=([^;]+)/.exec(cookie)?.[1];
            if (answer.status !== 200 || !token) {
                throw new Error(`pairing failed: ${answer.status} ${answer.body}`);
            }

            return token;
        },
        async close() {
            await service.close();
            await rm(dataDir, { recursive: true, force: true });
        },
    };
}

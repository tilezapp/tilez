import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { driverSecretKeys } from '@tilez/drivers/config';
import { isHomeNetworkAddress } from '@tilez/util';
import { createAdminModule, createAdminStore, createAppModule, createDashboardsModule, createDashboardStore, createPairingModule, createPairingSettingsStore, createPairingStore, createPinGuard, createSecretStore, createServerInfoModule, createService, inUse, loadSecretKey, readServiceConfig, serverVersion, withSecretStore, type DashboardStore, type PairingMode, type SecretStore, type ServiceModule } from '@tilez/server-core';
import { readAnnounceConfig, startAnnouncing, type Announcement } from './announce/announce.ts';
import { createBridgeModule, readBridgeConfig, removeBrowserCopies } from './bridge/bridge_module.ts';
import { isAllowedAddress } from './bridge/network_policy.ts';
import { readChromiumConfig } from './displays/chromium.ts';
import { createDisplayPages } from './displays/display_pages.ts';
import { createDisplaysModule } from './displays/displays_module.ts';
import { createPresence, newsOf } from './presence/presence.ts';
import { createPresenceModule, findIn } from './presence/presence_module.ts';
import { createHubLogging } from './logging/hub_logging.ts';
import { readLoggingConfig } from './logging/logging_module.ts';
import { createHubUpdatesStore } from './updates/hub_updates_store.ts';
import { BUILT_IMAGE_LEVEL } from './updates/image_level.ts';
import { createUpdatesModule, readUpdatesConfig } from './updates/updates_module.ts';

// tilez-hub (decision §11; docs/specs/casa-server.md CS-1, CS-2), the Tilez Hub on a home device:
// pairing as its admin sets it and its one admin password (docs/specs/hub-pairing.md), the app for
// paired browsers, the dashboards it keeps, the mDNS announcement and, unless switched off, the bridge
// module. Plain HTTP, behind a reverse proxy that provides HTTPS. Settings come from the environment
// (@tilez/server-core's config.ts, bridge/bridge_module.ts); pairing and the password from the admin page.

/** How often the announcement looks whether the admin changed how devices pair (HP-12). */
const PAIRING_LOOK_MS = 5_000;

const log = (message: string) : void => console.log(`${new Date().toISOString()} ${message}`);

/** tilez-cloud's settings, which do nothing here. */
const NOT_HERE = {
    CASA_OPEN_METEO_KEY: 'on tilez-hub: the weather service is tilez-cloud\'s',
    CASA_OPEN_METEO_DAILY_CALLS: 'on tilez-hub: the weather service is tilez-cloud\'s',
};

/**
 * The dashboards, with their credentials in the files (CASA_SECRETS=file, the default) or kept apart,
 * encrypted with the server's key (store; docs/specs/secrets.md SE-5, SE-6).
 */
function dashboardStoreOf(config: { dataDir: string; secrets: 'file' | 'store'; secretKeyFile: string | undefined }, log: (message: string) => void) : { dashboards: DashboardStore; secrets?: SecretStore } {
    const dashboards = createDashboardStore(config.dataDir);

    if (config.secrets === 'file' || config.secretKeyFile === undefined) {
        return { dashboards };
    }

    const { key, made } = loadSecretKey(config.secretKeyFile);

    if (made) {
        log(`secrets: made the server's key in ${config.secretKeyFile}; keep a copy apart from the data folder: without it, the credentials kept apart are lost`);
    }

    log('secrets: credentials are kept apart from the dashboard files, encrypted (CASA_SECRETS=store)');

    const secrets = createSecretStore(config.dataDir, key);

    return { dashboards: withSecretStore(dashboards, secrets, driverSecretKeys), secrets };
}

/** This machine's addresses on its home networks, for the log: where a browser reaches the hub without a proxy. */
/** The address the hub's own pages reach it at (the displays' pages, displays.md DY-20): this machine, unless it listens on one address only. */
function pageHostOf(listenAddress: string | undefined) : string {
    if (listenAddress === undefined || ['0.0.0.0', '::', '127.0.0.1'].includes(listenAddress)) {
        return '127.0.0.1';
    }

    return listenAddress.includes(':') ? `[${listenAddress}]` : listenAddress;
}

function homeAddresses(port: number) : string[] {
    return Object.values(os.networkInterfaces())
        .flatMap((entries) => entries ?? [])
        .filter((entry) => entry.family === 'IPv4' && !entry.internal && isHomeNetworkAddress(entry.address))
        .map((entry) => `http://${entry.address}:${port}/`);
}

async function main() : Promise<void> {
    // dist/main.cjs -> apps/tilez-hub/dist; the built app is apps/app/dist. The image sets CASA_WEB_ROOT.
    const config = readServiceConfig(process.env, { kind: 'tilez-hub', defaultWebRoot: path.resolve(__dirname, '..', '..', 'app', 'dist'), notHere: NOT_HERE });
    const bridgeConfig = readBridgeConfig(process.env);
    const announceConfig = readAnnounceConfig(process.env);
    const updatesConfig = readUpdatesConfig(process.env);
    const loggingConfig = readLoggingConfig(process.env);

    if (!existsSync(path.join(config.webRoot, 'index.html'))) {
        log(`app: no app bundle in ${config.webRoot} (pnpm build:web, or set CASA_WEB_ROOT)`);
    }

    for (const setting of config.unused) {
        log(`service: ${setting.name} does nothing ${setting.why}; remove it`);
    }

    const pairing = createPairingStore(config.dataDir);
    const pairingSettings = createPairingSettingsStore(config.dataDir);
    const admin = createAdminStore(config.dataDir);
    const { dashboards, secrets } = dashboardStoreOf(config, log);
    // Data logging (docs/specs/data-logging.md): its drivers reach the network as the bridge's do.
    const logging = loggingConfig.enabled
        ? createHubLogging({ dataDir: config.dataDir, dashboards, secrets, allowAddress: (address) => isAllowedAddress(bridgeConfig.policy, address), serverDir: __dirname, port: config.port, log })
        : undefined;
    // The image the launcher runs this from (hub-updates HU-6): its own release, its app and its level.
    // Without the launcher (`node main.cjs`), this server's own folder and app.
    const updates = createHubUpdatesStore(config.dataDir, process.env.CASA_IMAGE_DIR ?? __dirname, process.env.CASA_IMAGE_WEB_ROOT ?? config.webRoot, serverVersion);
    const runningRelease = Number(process.env.CASA_HUB_RELEASE) || undefined;
    const sendToLauncher = process.send?.bind(process);

    if (existsSync(path.join(config.dataDir, 'tls'))) {
        log(`service: ${path.join(config.dataDir, 'tls')} is not used any more (the server's own certificates, removed); it holds their private keys, delete it`);
    }

    // Browsers load the hub's dashboards from it now, and keep no copy (hub-usability.md HB-8).
    const copiesRemoved = await removeBrowserCopies(pairing);

    if (copiesRemoved > 0) {
        log(`bridge: removed ${copiesRemoved} copies of dashboards that browsers kept, with their credentials: they load them from the hub now`);
    }

    const modeOf = () : PairingMode => pairingSettings.get().mode;
    // What the browsers and apps show now, and whether they are online (hub-usability.md HB-18).
    const presence = createPresence();
    // The PIN's guard, one for every way a device types the PIN: pairing, and a display's joining (displays.md DY-12).
    const pins = createPinGuard();
    // A page for each display, in the hub's Chromium (displays.md DY-20), at the hub's own address,
    // known once it listens.
    let pageOrigin: string | undefined;
    const displayPages = createDisplayPages({
        chromium: readChromiumConfig(process.env),
        profileDir: path.join(config.dataDir, 'displays', 'chromium'),
        origin: () => pageOrigin,
        dashboardNameOf: async (id) => (await dashboards.list()).find((entry) => entry.id === id)?.name,
        log,
    });
    const modules: ServiceModule[] = [
        // Every paired device may do everything: no roles on a hub (HP-1).
        createPairingModule(pairing, log, { settings: pairingSettings, roles: false, hasAdminPassword: () => admin.hasPassword(), presence: (id) => presence.of(id), pins }),
        createAdminModule(admin, pairing, log),
        createUpdatesModule({
            store: updates,
            config: updatesConfig,
            version: serverVersion,
            runningBuild: runningRelease ?? updates.image().build,
            runningSource: runningRelease === undefined ? 'image' : 'downloaded',
            imageLevel: Number(process.env.CASA_IMAGE_LEVEL) || BUILT_IMAGE_LEVEL,
            switchServer: sendToLauncher ? () => void sendToLauncher({ type: 'switch' }) : undefined,
            log,
        }),
        ...(bridgeConfig.enabled ? [createBridgeModule(bridgeConfig, pairing, log, presence)] : []),
        createPresenceModule(presence, findIn(dashboards)),
        // Touchscreens without a browser: their own connection, and joining (displays.md DY-12, DY-30).
        createDisplaysModule({ pairing, settings: pairingSettings, pins, log, pages: displayPages }),
        ...(logging ? [logging] : []),
        // tilez-hub's one space (permissions.ts HOME_SPACE): its dashboards stay where they were. A
        // dashboard saved, renamed or deleted is told to the open pages, which follow it (hub-usability.md
        // HB-4), and to data logging, whose connections follow it too (HB-19).
        createDashboardsModule(() => dashboards, log, {
            onChange: (_space, change) => {
                presence.tellPages(newsOf(change));
                void logging?.dashboardChanged(change);
            },
        }),
        // Last: it answers every other GET.
        createAppModule(config.webRoot),
    ];

    // The PIN goes where a code does: apps from before it pair with it unchanged (HP-12).
    modules.unshift(createServerInfoModule('tilez-hub', serverVersion, () => [modeOf()], modules, announceConfig.name));

    const service = createService({
        pairing,
        modules,
        proxy: config.front.kind === 'proxy' ? { addresses: config.front.addresses, homeNetwork: config.front.homeNetwork } : null,
        openPairing: () => modeOf() === 'open',
        roles: false,
        admin,
        // A display's page, from this machine, as the display (DY-27).
        principal: (request) => displayPages.clientOf(request),
        log,
    });
    const port = await inUse(service.listen(config.port, config.listenAddress), config.port, 'CASA_PORT');

    pageOrigin = `http://${pageHostOf(config.listenAddress)}:${port}`;

    // Up: a release on trial is kept (HU-8).
    sendToLauncher?.({ type: 'ready' });

    if (logging) {
        await logging.start();
    } else {
        log('logging: off (CASA_LOGGING=off)');
    }

    // The announcement says whether an app needs a code; a PIN goes where a code does. Announced again
    // when the admin changes it.
    const homeUrl = config.front.kind === 'proxy' && config.front.homeNetwork ? homeAddresses(port)[0] : undefined;
    const announcedWay = () : 'open' | 'code' => (modeOf() === 'open' ? 'open' : 'code');
    let announced = announcedWay();
    let announcement: Announcement | undefined = startAnnouncing(announceConfig, announced, port, log, homeUrl);
    const lookAtPairing = setInterval(() => {
        if (announcedWay() !== announced) {
            announced = announcedWay();
            void announcement?.stop();
            announcement = startAnnouncing(announceConfig, announced, port, log, homeUrl);
        }
    }, PAIRING_LOOK_MS);

    lookAtPairing.unref();
    const direct = `http://localhost:${port}/`;

    log(`service: tilez-hub ${serverVersion}`);
    log(`service: http on port ${port}${config.front.kind === 'proxy' ? `, behind a reverse proxy${config.front.homeNetwork ? `, and for the home network directly: ${homeAddresses(port).join(', ') || `http://<this machine>:${port}/`}` : ''}` : `, without a proxy, on this machine only: ${direct}`}; modules: ${modules.map((module) => module.name).join(', ')}`);
    log(`service: data in ${config.dataDir}, app from ${config.webRoot}`);

    const mode = modeOf();

    // Not required, but asked for (HP-4).
    if (!admin.hasPassword()) {
        log('admin: no admin password yet: every paired browser can open the admin page. Set one there, or with node cli.cjs admin-password');
    }

    if (mode === 'open') {
        log('pairing: open (set on the admin page). Every device that reaches the hub is paired without a code and can use the bridge into the home network');
    } else if (mode === 'pin') {
        log('pairing: with the PIN set on the admin page (node cli.cjs pairing shows it)');
    } else if ((await pairing.clients()).length === 0) {
        const { code, expires } = await pairing.createCode();
        const address = config.front.kind === 'proxy' ? "the server's address at your reverse proxy" : direct;
        log(`pairing: no browser is paired yet. Open ${address} and use the code ${code} (until ${expires.toLocaleTimeString()})`);
    }

    const stop = () : void => {
        log('service: stopping');
        void Promise.all([announcement?.stop(), service.close()]).then(() => process.exit(0));
    };

    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
}

main().catch((error: unknown) => {
    log(`service: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
});

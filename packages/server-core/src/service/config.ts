import path from 'node:path';
import { parseIpRange, type IpRange } from '@tilez/util';

// The service's own settings, from the environment (the Docker way). Each module reads its own
// settings the same way (readBridgeConfig in bridge/bridge_module.ts), so a module can be added or switched off
// without touching these.

/**
 * How browsers reach the server. The server speaks plain HTTP only: TLS is the reverse proxy's or
 * the platform's (Azure), since 2026-10-24.
 */
export type Front =
    /**
     * Behind the owner's reverse proxy (nginx Proxy Manager, Caddy, Traefik) or the platform's front
     * end, which provides HTTPS. The default. Requests from `addresses` (the proxy) are served; with
     * `homeNetwork` (tilez-hub's CASA_HOME_NETWORK, on by default), the home network's devices too, directly,
     * over plain http, so that a browser needs only the hub's address (the owner, 2026-11-06).
     */
    | { kind: 'proxy'; addresses: IpRange[]; homeNetwork: boolean }
    /** No proxy, on this machine only (CASA_PROXY_ADDRESSES=off): tests and checks in a browser on `http://localhost`. */
    | { kind: 'direct' };

/**
 * The Node servers (docs/specs/casa-server.md CS-1, CS-2): tilez-hub on a home device (the bridge,
 * pairing as its admin sets it), tilez-cloud in the cloud, always behind the platform's front end,
 * pairing by code only. Each app says which it is; tilez-pico is MicroPython.
 */
export type ServerKind = 'tilez-hub' | 'tilez-cloud';

/** A setting that is set but does nothing, and why, for a warning in the log. */
export interface UnusedSetting {
    name: string;
    why: string;
}

export interface ConfigOptions {
    kind: ServerKind;
    /** Where the bundle is when CASA_WEB_ROOT is not set. */
    defaultWebRoot: string;
    /** Settings of modules this server does not have, with why: warned, as they do nothing here. */
    notHere?: Readonly<Record<string, string>>;
}

export interface ServiceConfig {
    kind: ServerKind;
    /** Everything the service keeps: pairings, dashboards, each browser's storage. */
    dataDir: string;
    /** The app bundle (apps/app/dist). */
    webRoot: string;
    front: Front;
    port: number;
    /** The address to listen on; all by default, the loopback address without a proxy. */
    listenAddress: string | undefined;
    /** Where credentials are kept (docs/specs/secrets.md SE-5, SE-6): in the dashboard files (CASA_SECRETS=file, the default), or apart, encrypted (store). */
    secrets: 'file' | 'store';
    /** The server's key for `store` (CASA_SECRET_KEY_FILE), outside the data folder. */
    secretKeyFile: string | undefined;
    unused: UnusedSetting[];
}

export class ConfigError extends Error {}

/** Where a reverse proxy on the same machine connects from: the machine itself, or a Docker network. */
export const DEFAULT_PROXY_ADDRESSES = '127.0.0.0/8,::1,172.16.0.0/12';

const list = (value: string | undefined) : string[] => (value ?? '').split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');

function port(value: string | undefined, fallback: number, name: string) : number {
    if (value === undefined || value === '') {
        return fallback;
    }

    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
        throw new ConfigError(`${name} must be a port number, not ${JSON.stringify(value)}`);
    }

    return parsed;
}

/**
 * Settings of the server's own TLS, removed on 2026-10-24. Those that made it serve HTTPS stop it, so
 * that it never quietly serves plain HTTP instead; the others did nothing behind a proxy, and a
 * server that has them is only warned (an older hub can have CASA_HOSTNAMES left from its first days).
 */
const HTTPS_SETTINGS = ['CASA_TLS_CERT', 'CASA_TLS_KEY'];
const UNUSED_TLS_SETTINGS = ['CASA_CERTIFICATE_PORT', 'CASA_HOSTNAMES'];

/** CASA_PROFILE chose what the one server was until the split (2026-10-30); the kinds its values are now, by their names before Tilez (2026-11-04) too. */
const PROFILES: Readonly<Record<string, ServerKind>> = {
    'local-admin': 'tilez-hub',
    'public-server': 'tilez-cloud',
    'casa-node': 'tilez-hub',
    'casa-cloud': 'tilez-cloud',
    'tilez-hub': 'tilez-hub',
    'tilez-cloud': 'tilez-cloud',
};

/**
 * Settings that set how devices got in until 2026-11-13: tilez-hub's admin sets pairing on its admin
 * page now, and has one admin password instead of users (docs/specs/hub-pairing.md HP-6, HP-10).
 */
const PAIRING_SETTINGS: Readonly<Record<ServerKind, Readonly<Record<string, string>>>> = {
    'tilez-hub': {
        CASA_PAIRING: 'any more: pairing is set on the admin page',
        CASA_USERS: 'any more: the hub has one admin password, set on its admin page',
    },
    'tilez-cloud': {
        CASA_PAIRING: 'on tilez-cloud: it pairs with codes',
        CASA_USERS: 'on tilez-cloud: it has accounts',
    },
};

const isLoopback = (address: string) : boolean => address === 'localhost' || address === '::1' || /^127\.\d+\.\d+\.\d+$/.test(address);

/**
 * CASA_DATA, CASA_WEB_ROOT, CASA_PROXY_ADDRESSES (or "off"), CASA_PORT, CASA_LISTEN, CASA_HOME_NETWORK,
 * CASA_SECRETS, CASA_SECRET_KEY_FILE. A CASA_PROFILE left from before the split stops a server of the
 * other kind, so that a wrong deploy never runs quietly.
 */
export function readServiceConfig(env: Record<string, string | undefined>, options: ConfigOptions) : ServiceConfig {
    const { kind } = options;
    const isCloud = kind === 'tilez-cloud';
    const unused: UnusedSetting[] = UNUSED_TLS_SETTINGS.filter((name) => env[name] !== undefined).map((name) => ({ name, why: "any more (the server's own certificates, removed)" }));

    if (env.CASA_PROFILE !== undefined) {
        const profileKind = PROFILES[env.CASA_PROFILE];
        if (profileKind !== kind) {
            throw new ConfigError(`CASA_PROFILE=${env.CASA_PROFILE}: this is ${kind}${profileKind ? `, not ${profileKind}` : ''}. Each kind of server is an app of its own now (docs/specs/casa-server.md CS-2): run the other one, or remove the setting`);
        }

        unused.push({ name: 'CASA_PROFILE', why: `any more: ${kind} is an app of its own` });
    }

    for (const [name, why] of Object.entries({ ...PAIRING_SETTINGS[kind], ...options.notHere })) {
        if (env[name] !== undefined) {
            unused.push({ name, why });
        }
    }

    // CASA_TLS=proxy said what is now the only way.
    const removed = HTTPS_SETTINGS.filter((name) => env[name] !== undefined);
    if (env.CASA_TLS !== undefined && env.CASA_TLS !== 'proxy') {
        removed.unshift('CASA_TLS');
    }
    if (removed.length > 0) {
        throw new ConfigError(`${removed.join(', ')}: the server has no TLS of its own any more; put a reverse proxy with HTTPS in front of it (apps/tilez-hub/README.md) and remove the setting`);
    }

    let front: Front;
    if (env.CASA_PROXY_ADDRESSES === 'off') {
        front = { kind: 'direct' };
    } else {
        const addresses = list(env.CASA_PROXY_ADDRESSES ?? DEFAULT_PROXY_ADDRESSES).map((entry) => {
            const range = parseIpRange(entry);
            if (!range) {
                throw new ConfigError(`CASA_PROXY_ADDRESSES: ${JSON.stringify(entry)} is not an address or a range such as 192.168.1.5 or 172.16.0.0/12`);
            }

            return range;
        });
        // The home network served directly: a hub's default; never tilez-cloud, which is on no home network.
        const homeNetwork = env.CASA_HOME_NETWORK ?? (isCloud ? 'off' : 'on');
        if (homeNetwork !== 'on' && homeNetwork !== 'off') {
            throw new ConfigError(`CASA_HOME_NETWORK must be "on" or "off", not ${JSON.stringify(homeNetwork)}`);
        }
        if (isCloud && homeNetwork === 'on') {
            throw new ConfigError('tilez-cloud: CASA_HOME_NETWORK cannot be "on"; it is reached through its platform\'s front end only');
        }

        front = { kind: 'proxy', addresses, homeNetwork: homeNetwork === 'on' };
    }

    const listenAddress = env.CASA_LISTEN || (front.kind === 'direct' ? '127.0.0.1' : undefined);
    if (front.kind === 'direct' && (isCloud || !isLoopback(listenAddress ?? ''))) {
        throw new ConfigError('CASA_PROXY_ADDRESSES=off serves plain HTTP without a proxy: only on this machine (CASA_LISTEN 127.0.0.1, ::1 or localhost), and not on tilez-cloud');
    }

    const dataDir = path.resolve(env.CASA_DATA ?? 'data');
    const secrets = env.CASA_SECRETS ?? 'file';
    if (secrets !== 'file' && secrets !== 'store') {
        throw new ConfigError(`CASA_SECRETS must be "file" or "store", not ${JSON.stringify(secrets)}`);
    }
    // tilez-cloud keeps credentials end-to-end instead (secrets SE-10), which it does not do yet.
    if (secrets === 'store' && kind === 'tilez-cloud') {
        throw new ConfigError('CASA_SECRETS is for tilez-hub; tilez-cloud keeps credentials end-to-end (docs/specs/secrets.md SE-10)');
    }
    const secretKeyFile = env.CASA_SECRET_KEY_FILE ? path.resolve(env.CASA_SECRET_KEY_FILE) : undefined;
    if (secrets === 'store' && secretKeyFile === undefined) {
        throw new ConfigError('CASA_SECRETS=store needs CASA_SECRET_KEY_FILE: where the server keeps its key, outside the data folder');
    }
    // Inside the data folder, a copy of it would hold the key with what it opens (SE-6).
    if (secretKeyFile !== undefined && !path.relative(dataDir, secretKeyFile).startsWith('..') && !path.isAbsolute(path.relative(dataDir, secretKeyFile))) {
        throw new ConfigError('CASA_SECRET_KEY_FILE must be outside the data folder (CASA_DATA): a copy of the data folder would hold the key too');
    }

    return {
        kind,
        dataDir,
        webRoot: path.resolve(env.CASA_WEB_ROOT ?? options.defaultWebRoot),
        front,
        port: port(env.CASA_PORT, 8080, 'CASA_PORT'),
        listenAddress,
        secrets,
        secretKeyFile,
        unused,
    };
}

export const configList = list;

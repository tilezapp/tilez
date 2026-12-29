import os from 'node:os';
import { announceMdns, type Announcement } from '@tilez/bridge-node';

export type { Announcement };

// The server announces itself on the LAN by mDNS (`_casa._tcp`, settings spec ST-9), so that "Add a
// Tilez Hub" in the apps can list it instead of asking for its address. What it announces is the
// address the apps should use (`url` in the TXT record), the reverse proxy's, which only the owner
// knows (CASA_PUBLIC_URL). `pairing` says whether an app needs a pairing code.

export const SERVICE_TYPE = '_casa._tcp';

export interface AnnounceConfig {
    enabled: boolean;
    /** The name the apps list: CASA_NAME, or the machine's name. */
    name: string;
    /** The address the apps should use: CASA_PUBLIC_URL. */
    publicUrl: string | undefined;
}

/** CASA_MDNS (on | off, default on), CASA_NAME, CASA_PUBLIC_URL. */
export function readAnnounceConfig(env: Record<string, string | undefined>) : AnnounceConfig {
    const switched = env.CASA_MDNS ?? 'on';
    if (switched !== 'on' && switched !== 'off') {
        throw new Error(`CASA_MDNS must be "on" or "off", not ${JSON.stringify(switched)}`);
    }

    const publicUrl = env.CASA_PUBLIC_URL?.trim() || undefined;
    // http too: a proxy on the LAN without TLS (http://hub.lan; the owner, 2026-11-06).
    if (publicUrl !== undefined && !/^https?:\/\/[^/\s]+\/?$/i.test(publicUrl)) {
        throw new Error(`CASA_PUBLIC_URL must be the server's address at the reverse proxy, such as https://casa.example.com/ or http://hub.lan/, not ${JSON.stringify(publicUrl)}`);
    }

    return { enabled: switched === 'on', name: env.CASA_NAME?.trim() || os.hostname(), publicUrl };
}

/**
 * The address to announce: CASA_PUBLIC_URL, ending in "/"; without it, the hub's own on the home network
 * (`homeUrl`, when it serves the home network directly: CASA_HOME_NETWORK); else none.
 */
export function announcedUrl(config: AnnounceConfig, homeUrl?: string) : string | undefined {
    if (config.publicUrl === undefined) {
        return homeUrl;
    }

    return config.publicUrl.endsWith('/') ? config.publicUrl : `${config.publicUrl}/`;
}

/** Starts announcing, or says in the log why not; undefined when nothing is announced. */
export function startAnnouncing(config: AnnounceConfig, pairing: 'code' | 'open', port: number, log: (message: string) => void, homeUrl?: string) : Announcement | undefined {
    if (!config.enabled) {
        return undefined;
    }
    const url = announcedUrl(config, homeUrl);
    if (url === undefined) {
        log('mdns: not announced: set CASA_PUBLIC_URL to the address the apps use at your reverse proxy (https://casa.example.com/), or CASA_MDNS=off');

        return undefined;
    }

    // `pairing`: whether an app needs a code (`code`) or pairs without one (`open`).
    const announcement = announceMdns(SERVICE_TYPE, config.name, port, { url, v: '1', pairing }, log);
    log(`mdns: announced as "${config.name}" (${SERVICE_TYPE}), ${url}`);

    return announcement;
}

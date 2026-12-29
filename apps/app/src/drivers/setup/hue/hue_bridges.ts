import type { Bridge, BrowsedService } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';

// Where Hue bridges are (hue-driver spec HU-22, HU-23, HU-27): announced on the network as
// `_hue._tcp`, with their id in the TXT record, or listed by Signify's online finder for the
// internet address the request comes from. All through the bridge (CLAUDE.md, "Targets").

/** Signify's finder: the bridges that last reported from the same internet address. Rate-limited. */
export const HUE_FINDER_URL = 'https://discovery.meethue.com/';

const BROWSE_MS = 3_000;
const FINDER_TIMEOUT_MS = 10_000;
/** A bridge id: 16 hex digits, as the bridge's certificate names it (HU-14). */
const BRIDGE_ID_PATTERN = /^[0-9a-f]{16}$/;

export interface HueBridgeFound {
    /** Its id in lower case, where it said it. */
    readonly id: string | undefined;
    /** "Hue Bridge - 4A2C10", or the id when found online. */
    readonly name: string;
    /** Its IPv4 address where it has one. */
    readonly address: string;
    /** Found by Signify's finder, not on the network. */
    readonly isOnline: boolean;
}

const idOf = (text: unknown) : string | undefined => {
    const id = typeof text === 'string' ? text.trim().toLowerCase() : '';

    return BRIDGE_ID_PATTERN.test(id) ? id : undefined;
};

/** The bridges among the services found on the network. */
export function bridgesFromServices(services: readonly BrowsedService[]) : HueBridgeFound[] {
    return services.flatMap((service) => {
        const address = service.addresses.find((candidate) => !candidate.includes(':')) ?? service.addresses[0];

        return address ? [{ id: idOf(service.txt.bridgeid), name: service.name, address, isOnline: false }] : [];
    });
}

/** The bridges in the finder's answer, `[{ "id", "internalipaddress", "port" }]`; anything else gives none. */
export function bridgesFromFinder(answer: unknown) : HueBridgeFound[] {
    if (!Array.isArray(answer)) {
        return [];
    }

    return answer.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) {
            return [];
        }

        const { id, internalipaddress: address } = entry as Record<string, unknown>;
        const bridgeId = idOf(id);

        return typeof address === 'string' && address !== '' ? [{ id: bridgeId, name: bridgeId ? `Hue Bridge - ${bridgeId.slice(-6).toUpperCase()}` : 'Hue Bridge', address, isOnline: true }] : [];
    });
}

/** One entry per bridge, the network's first; sorted by name. */
export function mergeBridges(...lists: readonly (readonly HueBridgeFound[])[]) : HueBridgeFound[] {
    const merged: HueBridgeFound[] = [];

    for (const bridge of lists.flat()) {
        const isKnown = merged.some((each) => (bridge.id !== undefined && each.id === bridge.id) || each.address === bridge.address);
        if (!isKnown) {
            merged.push(bridge);
        }
    }

    return merged.sort((a, b) => a.name.localeCompare(b.name));
}

/** The bridges announcing themselves on this network. Rejects where the device cannot look. */
export async function lookOnNetwork(bridge: Bridge) : Promise<HueBridgeFound[]> {
    return bridgesFromServices(await bridge.net.browse('_hue._tcp', { timeoutMs: BROWSE_MS }));
}

/** Asks Signify's finder. Rejects with words for the user when it does not answer or refuses (HU-23). */
export async function lookOnline(bridge: Bridge) : Promise<HueBridgeFound[]> {
    let text = '';
    let status = 0;

    try {
        const response = await bridge.net.http.request({ method: 'GET', url: HUE_FINDER_URL, timeoutMs: FINDER_TIMEOUT_MS });
        status = response.status;
        const decoder = new TextDecoder();
        for await (const chunk of response.body) {
            text += decoder.decode(chunk, { stream: true });
        }
    } catch (error) {
        throw new Error("Could not look online. Type the bridge's address instead.", { cause: error });
    }
    if (status !== 200) {
        throw new Error("Could not look online. Type the bridge's address instead.");
    }

    try {
        return bridgesFromFinder(JSON.parse(text));
    } catch (error) {
        throw new Error("Could not look online. Type the bridge's address instead.", { cause: error });
    }
}

/** The name of the dashboard's Hue connection to this bridge, by its id, or by its address for one without an id. */
export function connectionTo(dashboard: Dashboard, found: HueBridgeFound) : string | undefined {
    return Object.entries(dashboard.connections).find(([, connection]) => {
        if (connection.driver !== 'hue') {
            return false;
        }

        const id = idOf(connection.config.bridgeId);

        return id !== undefined && found.id !== undefined ? id === found.id : connection.config.host === found.address;
    })?.[0];
}

/** Where a connection's bridge is now, when it was found at another address than its `host` (HU-27). */
export function movedTo(config: Readonly<Record<string, unknown>>, found: readonly HueBridgeFound[]) : HueBridgeFound | undefined {
    const id = idOf(config.bridgeId);
    if (id === undefined) {
        return undefined;
    }

    return found.find((bridge) => bridge.id === id && bridge.address !== config.host);
}

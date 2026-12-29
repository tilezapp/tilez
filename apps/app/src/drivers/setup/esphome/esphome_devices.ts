import type { Bridge, BrowsedService } from '@tilez/bridge';
import type { Choice } from '@tilez/driver-sdk';
import type { Dashboard } from '@tilez/model';
import { bytesToBase64 } from '@tilez/util';
import type { CatalogType } from '../../../editing/tile_catalog.ts';
import type { OfferedGroup, OfferedTile } from '../choose_tiles.tsx';
import { valueTile } from '../value_tiles.ts';
import type { SetupProbe } from '../driver_probe.ts';

// ESPHome's setup flow, without its screens (esphome-driver spec EH-7): the devices announced on the
// network, the dashboard's connection to one, where a connection's device went, a new key for a
// device that has none (QE-6), its /metrics page as a way in that only reads (EH-11), and what the
// Choose step offers.

/**
 * How long one look takes. An ESP device on Wi-Fi answers few questions: a real sensor
 * answered 3 to 4 of 20, one a second, so 3 s (the hubs' flows) often found nothing (the owner,
 * 2026-11-21: finding a device sometimes took several tries). The Find step looks
 * `LOOKS` times, adding what each finds.
 */
const BROWSE_MS = 8_000;
const DEFAULT_PORT = 6053;
const METRICS_PORT = 80;

/**
 * Whether a device has a `/metrics` page: its port where it announces one (`_prometheus-http._tcp`),
 * `none` where it does not, `unknown` for a typed address, or where the network could not be asked.
 */
export type MetricsPage = number | 'none' | 'unknown';

export interface EsphomeFound {
    /** Its friendly name ("Temp Sensor 123456"), or its node name. */
    readonly name: string;
    /** Its IPv4 address where it has one. */
    readonly address: string;
    readonly port: number;
    /** 12 lower-case hex digits, as its TXT record gives it: how a moved device is found again. */
    readonly mac: string | undefined;
    /** What it runs on and its ESPHome version: "RP2 · 2026.10.2". */
    readonly about: string | undefined;
    readonly metrics: MetricsPage;
}

const macOf = (value: unknown) : string | undefined => {
    const digits = typeof value === 'string' ? value.replace(/[^0-9a-f]/gi, '').toLowerCase() : '';

    return digits.length === 12 ? digits : undefined;
};

/**
 * The ESPHome devices among the services found on the network (`_esphomelib._tcp`), each with its
 * `/metrics` page where `metricsServices` (`_prometheus-http._tcp`) has one: the same instance name,
 * or an address in common (esphome-driver spec §1.3). Without `metricsServices`, that is not known.
 */
export function devicesFromServices(services: readonly BrowsedService[], metricsServices?: readonly BrowsedService[]) : EsphomeFound[] {
    return services
        .flatMap((service) => {
            const address = service.addresses.find((candidate) => !candidate.includes(':')) ?? service.addresses[0];
            const name = service.txt.friendly_name?.trim() || service.name;
            const about = [service.txt.platform, service.txt.version].filter((part) => part !== undefined && part !== '').join(' · ');
            const page = metricsServices?.find((candidate) => candidate.name === service.name || candidate.addresses.some((each) => service.addresses.includes(each)));
            const metrics: MetricsPage = metricsServices === undefined ? 'unknown' : page ? page.port || METRICS_PORT : 'none';

            return address ? [{ name, address, port: service.port || DEFAULT_PORT, mac: macOf(service.txt.mac), about: about || undefined, metrics }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The pages announced on the network; undefined where that could not be asked, so that it is not known. */
async function metricsPages(bridge: Bridge) : Promise<BrowsedService[] | undefined> {
    try {
        return await bridge.net.browse('_prometheus-http._tcp', { timeoutMs: BROWSE_MS });
    } catch {
        // iOS refuses a type its Info.plist does not list: the pages are then not known, not absent.
        return undefined;
    }
}

/** The ESPHome devices announcing themselves on this network. Rejects where the device cannot look. */
export async function lookOnNetwork(bridge: Bridge) : Promise<EsphomeFound[]> {
    const [services, pages] = await Promise.all([bridge.net.browse('_esphomelib._tcp', { timeoutMs: BROWSE_MS }), metricsPages(bridge)]);

    return devicesFromServices(services, pages);
}

/** How many times the Find step looks while it is open, `BROWSE_MS` each (EH-7). */
export const LOOKS = 4;

/**
 * What two looks found, as one list (EH-7): a device by its MAC (or address), with what the later
 * look says of it; a `/metrics` page that either look found is kept, since a device misses questions.
 */
export function mergeFound(before: readonly EsphomeFound[], now: readonly EsphomeFound[]) : EsphomeFound[] {
    const keyOf = (device: EsphomeFound) : string => device.mac ?? device.address;
    const merged = new Map(before.map((device) => [keyOf(device), device]));

    for (const device of now) {
        const earlier = merged.get(keyOf(device));
        const metrics = typeof device.metrics === 'number' || earlier === undefined ? device.metrics : typeof earlier.metrics === 'number' ? earlier.metrics : device.metrics;

        merged.set(keyOf(device), { ...device, metrics });
    }

    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A found device as a connection's configuration: its address, its port where not the usual one, its MAC. */
export function configOf(found: EsphomeFound) : Record<string, unknown> {
    return { host: found.address, ...(found.port !== DEFAULT_PORT ? { port: found.port } : {}), ...(found.mac ? { mac: found.mac } : {}) };
}

/**
 * A typed address as a connection's configuration: a host, with its port where one is typed and it
 * is not the usual one (`192.168.1.60:16053`, `[fe80::1]:6053`). A bare IPv6 address has no port.
 */
export function typedConfig(typed: string) : Record<string, unknown> {
    const address = typed.trim();
    const withPort = /^\[([^\]]+)\]:(\d{1,5})$/.exec(address) ?? /^([^:\s]+):(\d{1,5})$/.exec(address);

    if (!withPort) {
        return { host: address.replace(/^\[([^\]]+)\]$/, '$1') };
    }

    const [, host = '', portText = ''] = withPort;
    const port = Number(portText);

    if (port < 1 || port > 65535) {
        // Left as typed: the test says the address is not valid.
        return { host: address };
    }

    return port === DEFAULT_PORT ? { host } : { host, port };
}

/** Whether a connection reads its device through `/metrics` (EH-11). */
export const isMetrics = (config: Readonly<Record<string, unknown>>) : boolean => config.via === 'metrics';

/**
 * A connection's configuration through `/metrics` (EH-11): its address, MAC and key kept (the key for
 * a way back to the API), its port the page's where not the usual one.
 */
export function metricsConfigOf(config: Readonly<Record<string, unknown>>, port?: number) : Record<string, unknown> {
    const { port: _apiPort, via: _via, ...rest } = config;

    return { ...rest, via: 'metrics', ...(port !== undefined && port !== METRICS_PORT ? { port } : {}) };
}

/** A connection's configuration over the API, from one through `/metrics`: its port was the page's. */
export function apiConfigOf(config: Readonly<Record<string, unknown>>) : Record<string, unknown> {
    const { port: _metricsPort, via: _via, ...rest } = config;

    return rest;
}

/** The name of the dashboard's ESPHome connection to this device: by its MAC, or by its address for a connection without one. */
export function connectionTo(dashboard: Dashboard, found: EsphomeFound) : string | undefined {
    return Object.entries(dashboard.connections).find(([, connection]) => {
        if (connection.driver !== 'esphome') {
            return false;
        }

        const mac = macOf(connection.config.mac);

        return mac !== undefined && found.mac !== undefined ? mac === found.mac : connection.config.host === found.address;
    })?.[0];
}

/** Where a connection's device is now, when it was found at another address than its `host` (EH-7). */
export function movedTo(config: Readonly<Record<string, unknown>>, found: readonly EsphomeFound[]) : EsphomeFound | undefined {
    const mac = macOf(config.mac);
    if (mac === undefined) {
        return undefined;
    }

    return found.find((device) => device.mac === mac && device.address !== config.host);
}

/**
 * A connection's name from the device's: "Temp Sensor 123456" suggests temp-sensor-123456. A typed
 * address is not a name: it suggests esphome, as other flows suggest their driver's.
 */
export function connectionNameFrom(deviceName: string) : string {
    const isAddress = /^[\d.]+$/.test(deviceName) || deviceName.includes(':');
    const slug = deviceName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');

    return isAddress || slug === '' ? 'esphome' : slug;
}

/** A new random key, as a device's YAML writes one (32 bytes, base64), for a device without a key (QE-6). */
export function newKey() : string {
    return bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
}

/** The tile each kind of entity becomes, by its domain; none for buttons and covers, whose tiles need more than a source. */
const TILE_OF: Readonly<Record<string, { group: string; type: CatalogType }>> = {
    light: { group: 'Lights', type: 'light' },
    climate: { group: 'Climate', type: 'thermostat' },
    switch: { group: 'Switches', type: 'switch' },
    fan: { group: 'Switches', type: 'switch' },
    sensor: { group: 'Sensor values', type: 'value' },
    number: { group: 'Sensor values', type: 'value' },
    binary_sensor: { group: 'States', type: 'status' },
    text_sensor: { group: 'States', type: 'status' },
    select: { group: 'States', type: 'status' },
};

const READ_ONLY_SWITCH = { group: 'States', type: 'status' } as const;

const GROUPS = ['Lights', 'Climate', 'Switches', 'Sensor values', 'States', 'Diagnostics'] as const;

/**
 * The Choose step's groups (EH-7, EH-10), from the driver's entities (`choices('entity')`, in the
 * device's order): each entity that becomes a tile, ticked, in its group; the diagnostic ones last,
 * not ticked. A device usually does one thing, so what it is for is ticked. Through `/metrics`
 * (`readsOnly`, EH-11), a switch cannot be switched: it becomes a state.
 */
export function offersFrom(entities: readonly Choice[], readsOnly = false) : OfferedGroup[] {
    const byGroup = new Map<string, OfferedTile[]>(GROUPS.map((group) => [group, []]));

    for (const entity of entities) {
        const domain = entity.value.slice(0, entity.value.indexOf('/'));
        const tile = readsOnly && (domain === 'switch' || domain === 'fan') ? READ_ONLY_SWITCH : TILE_OF[domain];
        if (!tile) {
            continue;
        }

        const group = entity.isDiagnostic ? 'Diagnostics' : tile.group;
        const params = { entity: entity.value };

        byGroup.get(group)?.push({
            key: entity.value,
            label: entity.label,
            detail: entity.detail,
            isTicked: !entity.isDiagnostic,
            tile: tile.type === 'value' ? valueTile(params, entity.gives) : { type: tile.type, params },
        });
    }

    return GROUPS.map((title) => ({ title, items: byGroup.get(title) ?? [] }));
}

/** What the Choose step offers. */
export async function esphomeOffers(probe: SetupProbe, readsOnly = false) : Promise<OfferedGroup[]> {
    return offersFrom(await probe.choices('entity', {}), readsOnly);
}

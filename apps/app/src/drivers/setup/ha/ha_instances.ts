import type { Bridge, BrowsedService } from '@tilez/bridge';
import type { Choice } from '@tilez/driver-sdk';
import type { Dashboard } from '@tilez/model';
import type { OfferedGroup } from '../choose_tiles.tsx';
import { valueTile } from '../value_tiles.ts';

// Home Assistant's setup flow, without its screens (home-assistant-driver spec §6): the instances
// announced on the network, the dashboard's connection to one, its address as a browser opens it,
// and what the Choose step offers.

export const DEFAULT_PORT = 8123;
const BROWSE_MS = 3_000;

export interface HaInstanceFound {
    /** Its `location_name` ("Home"), or the service's name. */
    readonly name: string;
    /** Its IPv4 address where it has one. */
    readonly address: string;
    readonly port: number;
    readonly version: string | undefined;
}

/** The instances among the services found on the network (`_home-assistant._tcp`, HA-9). */
export function instancesFromServices(services: readonly BrowsedService[]) : HaInstanceFound[] {
    return services
        .flatMap((service) => {
            const address = service.addresses.find((candidate) => !candidate.includes(':')) ?? service.addresses[0];
            const name = service.txt.location_name?.trim() || service.name;

            return address ? [{ name, address, port: service.port || DEFAULT_PORT, version: service.txt.version }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The instances announcing themselves on this network. Rejects where the device cannot look. */
export async function lookOnNetwork(bridge: Bridge) : Promise<HaInstanceFound[]> {
    return instancesFromServices(await bridge.net.browse('_home-assistant._tcp', { timeoutMs: BROWSE_MS }));
}

/** A found instance as a connection's configuration: the port only when it is not the usual one. */
export function configOf(found: HaInstanceFound) : Record<string, unknown> {
    return { host: found.address, ...(found.port === DEFAULT_PORT ? {} : { port: found.port }) };
}

/** Where a connection's configuration points: `http://192.168.1.22:8123`, or its URL as it is (as the driver makes it). */
export function addressOf(config: Readonly<Record<string, unknown>>) : string {
    const host = typeof config.host === 'string' ? config.host.trim().replace(/\/+$/, '') : '';
    if (/^https?:\/\//i.test(host)) {
        return host;
    }

    const port = typeof config.port === 'number' ? config.port : DEFAULT_PORT;
    const hasPort = /^\[.*\]:\d+$/.test(host) || /^[^:[\]]+:\d+$/.test(host);

    return `http://${hasPort ? host : `${host}:${port}`}`;
}

/** The name of the dashboard's Home Assistant connection to this instance: the same address and port. */
export function connectionTo(dashboard: Dashboard, found: HaInstanceFound) : string | undefined {
    const wanted = addressOf(configOf(found)).toLowerCase();

    return Object.entries(dashboard.connections).find(([, connection]) => connection.driver === 'homeassistant' && addressOf(connection.config).toLowerCase() === wanted)?.[0];
}

/** The four kinds the Choose step offers (HA-12), by the entity's domain, and the tile each becomes. */
const KINDS = [
    { title: 'Lights', domains: ['light'], type: 'light', isTicked: true },
    { title: 'Switches', domains: ['switch', 'input_boolean'], type: 'switch', isTicked: false },
    { title: 'Thermostats', domains: ['climate'], type: 'thermostat', isTicked: false },
    { title: 'Sensors', domains: ['sensor'], type: 'value', isTicked: false },
] as const;

/** The driver's entities (`choices('entity')`, their ids `<domain>.<name>`) in the Choose step's groups. */
export function offersFromEntities(entities: readonly Choice[]) : OfferedGroup[] {
    return KINDS.map(({ title, domains, type, isTicked }) => ({
        title,
        items: entities
            .filter((entity) => (domains as readonly string[]).includes(entity.value.split('.')[0] ?? ''))
            .map((entity) => {
                const params = { entity: entity.value };

                return { key: entity.value, label: entity.label, detail: entity.detail, isTicked, tile: type === 'value' ? valueTile(params, entity.gives) : { type, params } };
            }),
    }));
}

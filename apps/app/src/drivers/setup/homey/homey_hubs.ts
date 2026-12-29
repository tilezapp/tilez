import type { Bridge, BrowsedService } from '@tilez/bridge';
import type { Choice } from '@tilez/driver-sdk';
import type { Dashboard } from '@tilez/model';
import type { OfferedGroup, OfferedTile } from '../choose_tiles.tsx';
import { valueTile } from '../value_tiles.ts';
import type { SetupProbe } from '../driver_probe.ts';

// Homey's setup flow, without its screens (homey-driver spec §6): the Homeys announced on the
// network, the dashboard's connection to one, where a connection's Homey went, and what the Choose
// step offers.

const BROWSE_MS = 3_000;

export interface HomeyFound {
    /** Its name ("Anna's Homey Pro"), or the service's. */
    readonly name: string;
    /** Its IPv4 address where it has one. */
    readonly address: string;
    readonly model: string | undefined;
    /** Its id, in lower case: the API's `cloudId` (HO-9). */
    readonly id: string | undefined;
}

const idOf = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined);

/** The Homeys among the services found on the network (`_homey._tcp`, HO-7). */
export function homeysFromServices(services: readonly BrowsedService[]) : HomeyFound[] {
    return services
        .flatMap((service) => {
            const address = service.addresses.find((candidate) => !candidate.includes(':')) ?? service.addresses[0];
            const name = service.txt.name?.trim() || service.name;

            return address ? [{ name, address, model: service.txt.model, id: idOf(service.txt.id) }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The Homeys announcing themselves on this network. Rejects where the device cannot look. */
export async function lookOnNetwork(bridge: Bridge) : Promise<HomeyFound[]> {
    return homeysFromServices(await bridge.net.browse('_homey._tcp', { timeoutMs: BROWSE_MS }));
}

/** A found Homey as a connection's configuration: its address, and its id to find it again. */
export function configOf(found: HomeyFound) : Record<string, unknown> {
    return { host: found.address, ...(found.id ? { homeyId: found.id } : {}) };
}

/** The name of the dashboard's Homey connection to this Homey: by its id, or by its address for one without an id. */
export function connectionTo(dashboard: Dashboard, found: HomeyFound) : string | undefined {
    return Object.entries(dashboard.connections).find(([, connection]) => {
        if (connection.driver !== 'homey') {
            return false;
        }

        const id = idOf(connection.config.homeyId);

        return id !== undefined && found.id !== undefined ? id === found.id : connection.config.host === found.address;
    })?.[0];
}

/** Where a connection's Homey is now, when it was found at another address than its `host` (HO-12). */
export function movedTo(config: Readonly<Record<string, unknown>>, found: readonly HomeyFound[]) : HomeyFound | undefined {
    const id = idOf(config.homeyId);
    if (id === undefined) {
        return undefined;
    }

    return found.find((homey) => homey.id === id && homey.address !== config.host);
}

/** What a device is, by the role the driver gives first in its offers (`light`, `thermostat`, or `record`). */
const roleOf = (device: Choice) : string | undefined => device.offers?.[0];
const isLightOrThermostat = (device: Choice) : boolean => roleOf(device) === 'light' || roleOf(device) === 'thermostat';
/** Whether the device is a camera: its class, which the driver gives first in its detail ("camera · Garden"). */
const isCamera = (device: Choice) : boolean => device.detail?.split(' · ')[0] === 'camera';
const joined = (...parts: readonly (string | undefined)[]) : string | undefined => parts.filter((part) => part !== undefined && part !== '').join(' · ') || undefined;

/**
 * The Choose step's five groups (HO-11, HO-16), from the driver's devices (`choices('device')`) and, for
 * each device that is not a light or a thermostat, its values (`choices('capability')`).
 */
export function offersFrom(devices: readonly Choice[], valuesByDevice: ReadonlyMap<string, readonly Choice[]>) : OfferedGroup[] {
    const whole = (role: string, type: 'light' | 'thermostat', isTicked: boolean) : OfferedTile[] =>
        devices.filter((device) => roleOf(device) === role).map((device) => ({ key: device.value, label: device.label, detail: device.detail, isTicked, tile: { type, params: { device: device.value } } }));
    const others = devices.filter((device) => !isLightOrThermostat(device));

    const switches: OfferedTile[] = others
        .filter((device) => valuesByDevice.get(device.value)?.some((value) => value.value === 'onoff'))
        .map((device) => ({ key: `${device.value}:onoff`, label: device.label, detail: device.detail, isTicked: false, tile: { type: 'switch', params: { device: device.value, capability: 'onoff' } } }));

    // Homey's measurements and meters (`measure_co2`, `meter_power`), not a speaker's position or volume.
    const sensorValues: OfferedTile[] = others.flatMap((device) =>
        (valuesByDevice.get(device.value) ?? [])
            .filter((value) => value.gives?.kind === 'number' && /^(measure|meter)_/.test(value.value))
            .map((value) => ({
                key: `${device.value}:${value.value}`,
                label: `${device.label} ${value.label}`,
                detail: joined(value.detail, device.detail),
                isTicked: false,
                tile: valueTile({ device: device.value, capability: value.value }, value.gives),
            })),
    );

    // A camera's live video, or its picture where it has none (HO-16); not a speaker's album art.
    const cameras: OfferedTile[] = others.flatMap((device) => {
        const values = valuesByDevice.get(device.value) ?? [];
        const video = values.find((value) => value.gives?.kind === 'video');
        const picture = isCamera(device) ? values.find((value) => value.gives?.kind === 'image') : undefined;
        const chosen = video ?? picture;

        return chosen ? [{
            key: `${device.value}:${chosen.value}`,
            label: device.label,
            detail: joined(chosen.label, device.detail),
            isTicked: false,
            tile: { type: video ? 'video' : 'image', params: { device: device.value, capability: chosen.value } },
        }] : [];
    });

    return [
        { title: 'Lights', items: whole('light', 'light', true) },
        { title: 'Thermostats', items: whole('thermostat', 'thermostat', false) },
        { title: 'Plugs and switches', items: switches },
        { title: 'Sensor values', items: sensorValues },
        { title: 'Cameras', items: cameras },
    ];
}

/** What the Choose step offers, asking the driver for the values of each device that is not a light or a thermostat. */
export async function homeyOffers(probe: SetupProbe) : Promise<OfferedGroup[]> {
    const devices = await probe.choices('device', {});
    const others = devices.filter((device) => !isLightOrThermostat(device));
    // One device that cannot be read leaves out only its own values.
    const values = await Promise.all(others.map((device) => probe.choices('capability', { device: device.value }).catch(() => [])));

    return offersFrom(devices, new Map(others.map((device, index) => [device.value, values[index] ?? []])));
}

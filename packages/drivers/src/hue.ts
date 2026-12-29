import {
    describeValue,
    type Choice,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type HostStream,
    type HostTls,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { HUE_ROOT_CERTIFICATES } from './hue_ca.ts';

// Philips Hue through the bridge's v2 API (CLIP v2) over HTTPS (docs/specs/hue-driver.md §8).
//
// - The bridge is trusted by Signify's roots and its id (HU-13, HU-14): the connection's test learns
//   the id once, and pairs when there is no key (HU-3, HU-15).
// - A source is a light, a room, a zone or a sensor (`kind`, then `item`, its v2 id), and what to read
//   of it (`value`). A source made before v2 names its v1 number, found by v2's `id_v1` (HU-19).
// - The resources are read by type (`GET /clip/v2/resource/<type>`) and kept by id (HU-16). While the
//   runtime keeps refreshing, the event stream keeps them current, and a refresh asks nothing; without
//   it, a refresh reads them again (HU-18). The stream closes after `IDLE_MS` without a refresh.
// - Commands are `PUT`s to a light, a room's or zone's `grouped_light`, or a scene, paced as Signify
//   asks (HU-20); the changed resource is read again after one.

declare const TextDecoder: new () => { decode(bytes: Uint8Array, options?: { stream?: boolean }) : string };

type Json = Record<string, unknown>;

export type HueKind = 'light' | 'room' | 'zone' | 'sensor';
const KINDS: readonly HueKind[] = ['light', 'room', 'zone', 'sensor'];
const KIND_LABELS: Readonly<Record<HueKind, string>> = { light: 'Light', room: 'Room', zone: 'Zone', sensor: 'Sensor' };

/** The services a sensor device may have, and the value each gives (HU-17). */
const SENSOR_SERVICES = ['motion', 'temperature', 'light_level', 'button', 'device_power'] as const;
type SensorService = (typeof SENSOR_SERVICES)[number];

/** The resource types a kind is read from. */
const TYPES_OF: Readonly<Record<HueKind, readonly string[]>> = {
    light: ['light', 'device', 'zigbee_connectivity'],
    room: ['room', 'grouped_light', 'light', 'device'],
    zone: ['zone', 'grouped_light', 'light', 'device'],
    sensor: ['device', ...SENSOR_SERVICES],
};

/** No refresh for this long: nothing uses the bridge, so the event stream is closed. */
export const IDLE_MS = 120_000;
const WATCH_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** The bridge's event stream is opened again before the bridge's 10 minute limit on a request. */
const STREAM_TIMEOUT_MS = 9 * 60_000;
/** Signify's limits: about 10 commands a second to lights, 1 a second to rooms and zones (HU-20). */
const COMMAND_GAP_MS: Readonly<Record<string, number>> = { light: 100, grouped_light: 1_000, scene: 1_000 };
/** Color temperature in mireds, where a light does not say its own range. */
const DEFAULT_MIREK = { min: 153, max: 500 };
/** What a light, room or zone reads when the source names nothing: the whole light (light-tile.md LT-3). */
const DEFAULT_VALUE = 'light';
/** v1 values that v2 has no resource for (HU-17). */
const V1_ONLY: Readonly<Record<string, string>> = { daylight: 'daylight sensor', status: 'CLIP sensors', flag: 'CLIP sensors' };

const PAIR_FIRST = 'Pair with the bridge first: press its link button, then test the connection.';

const isRecord = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const optionalString = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' ? String(value) : undefined);
const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));
const clamp = (value: number, min: number, max: number) : number => Math.min(max, Math.max(min, value));
const recordOf = (value: unknown) : Json => (isRecord(value) ? value : {});
const nameOf = (resource: Json | undefined) : string | undefined => optionalString(recordOf(resource?.metadata).name);

class HueError extends Error {}

/** The bridge no longer knows the key: pairing again fixes it (HU-28). */
class KeyUnknownError extends HueError {}

// ---- Values -------------------------------------------------------------------------------------

/** `#rrggbb` from the CIE xy a light reports, at full brightness (Signify's conversion, sRGB). */
export function xyToHex(x: number, y: number) : string {
    if (!(y > 0)) {
        return '#ffffff';
    }
    const Y = 1;
    const X = (Y / y) * x;
    const Z = (Y / y) * (1 - x - y);
    let r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
    let g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
    let b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;
    const largest = Math.max(r, g, b);
    if (largest > 1) {
        [r, g, b] = [r / largest, g / largest, b / largest];
    }
    const gamma = (c: number) : number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
    const byte = (c: number) : string => Math.round(clamp(gamma(Math.max(0, c)), 0, 1) * 255).toString(16).padStart(2, '0');

    return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** The CIE xy of `#rrggbb`, for `setColor` (Signify's conversion, sRGB with its gamma undone). */
export function hexToXy(hex: string) : [number, number] | undefined {
    const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
    if (!match) {
        return undefined;
    }
    const linear = (part: string) : number => {
        const c = Number.parseInt(part, 16) / 255;
        return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
    };
    const [r, g, b] = [linear(match[1]!), linear(match[2]!), linear(match[3]!)];
    const X = r * 0.664511 + g * 0.154324 + b * 0.162028;
    const Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
    const Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
    const sum = X + Y + Z;
    if (sum === 0) {
        return [0.3227, 0.329];
    }

    return [Math.round((X / sum) * 10_000) / 10_000, Math.round((Y / sum) * 10_000) / 10_000];
}

/** Lux from a light level sensor's `light_level` (10000 × log10(lux) + 1). */
export const luxOf = (lightLevel: number) : number => Math.round(10 ** ((lightLevel - 1) / 10_000) * 10) / 10;

/** A button's event in words, after its number: `short_release` of button 1 is "1 short release". */
export const buttonEventText = (button: number | undefined, event: string) : string => `${button === undefined ? '' : `${button} `}${event.replace(/_/g, ' ')}`;

const onOf = (resource: Json) : boolean | null => (typeof recordOf(resource.on).on === 'boolean' ? (recordOf(resource.on).on as boolean) : null);
const brightnessOf = (resource: Json) : number | null => (typeof recordOf(resource.dimming).brightness === 'number' ? Math.round(recordOf(resource.dimming).brightness as number) : null);
/** In K, while the light is in color temperature (`mirek_valid`). */
const kelvinOf = (light: Json) : number | null => {
    const ct = recordOf(light.color_temperature);

    return ct.mirek_valid === true && typeof ct.mirek === 'number' && ct.mirek > 0 ? Math.round(1_000_000 / ct.mirek) : null;
};
const colorOf = (light: Json) : string | null => {
    const xy = recordOf(recordOf(light.color).xy);

    return typeof xy.x === 'number' && typeof xy.y === 'number' ? xyToHex(xy.x, xy.y) : null;
};
/** Brightness in percent: 0 when off. */
const percentOf = (resource: Json) : number | null => (onOf(resource) === false ? 0 : brightnessOf(resource));

/**
 * A light's whole state as the light tile reads it from every driver (light-tile.md LT-1): `switch`,
 * `level` (the brightness it has, or comes back at when off), `colorTemperature`, `color` and
 * `colorMode`, each where the light has it. v2 has no color mode: a valid mirek means color temperature.
 */
function lightRecord(light: Json) : Json {
    const on = onOf(light);
    const record: Json = { switch: on === true ? 'on' : on === false ? 'off' : null };
    const level = brightnessOf(light);
    if (level !== null) {
        record.level = level;
    }
    const kelvin = kelvinOf(light);
    if (kelvin !== null) {
        record.colorTemperature = kelvin;
    }
    const color = colorOf(light);
    if (color !== null) {
        record.color = color;
    }
    if (kelvin !== null) {
        record.colorMode = 'CT';
    } else if (color !== null) {
        record.colorMode = 'RGB';
    }

    return record;
}

/** A value as the editor's list says it: the whole light in words ("on · 80 % · 2725 K"), others as they are. */
function valueDetail(value: unknown, spec: { gives: ValueInfo }) : string {
    if (spec.gives.kind !== 'light' || !isRecord(value)) {
        return describeValue(value, spec.gives.unit);
    }

    return [
        value.switch,
        typeof value.level === 'number' ? `${value.level} %` : undefined,
        value.colorMode === 'RGB' ? value.color : typeof value.colorTemperature === 'number' ? `${value.colorTemperature} K` : undefined,
    ].filter((part) => typeof part === 'string').join(' · ');
}

// ---- The resources ------------------------------------------------------------------------------

/** The bridge's resources as last read and updated by events, by id. */
export class HueResources {
    readonly #byId = new Map<string, Json>();

    get(id: unknown) : Json | undefined {
        return typeof id === 'string' ? this.#byId.get(id) : undefined;
    }

    ofType(type: string) : Json[] {
        return [...this.#byId.values()].filter((resource) => resource.type === type);
    }

    /** Every resource of `type`, as the bridge answered: those it no longer has go. */
    replace(type: string, resources: readonly Json[]) : void {
        for (const [id, resource] of this.#byId) {
            if (resource.type === type) {
                this.#byId.delete(id);
            }
        }
        for (const resource of resources) {
            if (typeof resource.id === 'string') {
                this.#byId.set(resource.id, resource);
            }
        }
    }

    /**
     * One event's resources (`update`: what changed, merged in; `add`; `delete`), of the types that
     * were read: the others no source uses.
     */
    apply(event: string, resources: readonly Json[], read: ReadonlySet<string>) : void {
        for (const resource of resources) {
            const id = resource.id;
            if (typeof id !== 'string' || typeof resource.type !== 'string' || !read.has(resource.type)) {
                continue;
            }
            const known = this.#byId.get(id);
            if (event === 'delete') {
                this.#byId.delete(id);
            } else if (event === 'add') {
                this.#byId.set(id, resource);
            } else if (event === 'update' && known) {
                this.#byId.set(id, merge(known, resource));
            }
        }
    }

    /** The resources a resource names in its `services` or `children`, of one type. */
    linked(resource: Json | undefined, field: 'services' | 'children', rtype: string) : Json[] {
        const refs = Array.isArray(resource?.[field]) ? (resource[field] as unknown[]) : [];

        return refs.filter((ref) => isRecord(ref) && ref.rtype === rtype).map((ref) => this.get((ref as Json).rid)).filter((found): found is Json => found !== undefined);
    }

    /** The device that owns a service. */
    ownerOf(resource: Json | undefined) : Json | undefined {
        return this.get(recordOf(resource?.owner).rid);
    }

    /** A room's or zone's lights: a room holds devices, a zone lights. */
    lightsOf(group: Json) : Json[] {
        return [...this.linked(group, 'children', 'light'), ...this.linked(group, 'children', 'device').flatMap((device) => this.linked(device, 'services', 'light'))];
    }
}

/** `update` events carry only what changed: merged into the resource, objects by their fields. */
function merge(known: Json, change: Json) : Json {
    const merged: Json = { ...known };
    for (const [field, value] of Object.entries(change)) {
        merged[field] = isRecord(value) && isRecord(known[field]) ? merge(known[field] as Json, value) : value;
    }

    return merged;
}

interface ValueSpec {
    readonly label: string;
    readonly gives: ValueInfo;
    readonly read: (item: Json, resources: HueResources) => unknown;
}

const LIGHT_VALUES: Readonly<Record<string, ValueSpec>> = {
    light: { label: 'Light', gives: { kind: 'light' }, read: (light) => lightRecord(light) },
    on: { label: 'On', gives: { kind: 'onOff' }, read: (light) => onOf(light) },
    brightness: { label: 'Brightness', gives: { kind: 'level', unit: '%' }, read: (light) => percentOf(light) },
    colorTemperature: { label: 'Color temperature', gives: { kind: 'number', unit: 'K' }, read: (light) => kelvinOf(light) },
    color: { label: 'Color', gives: { kind: 'text' }, read: (light) => colorOf(light) },
    reachable: {
        label: 'Reachable',
        gives: { kind: 'onOff' },
        read: (light, resources) => {
            const status = resources.linked(resources.ownerOf(light), 'services', 'zigbee_connectivity')[0]?.status;
            return typeof status === 'string' ? status === 'connected' : null;
        },
    },
};

/** A room's or zone's `grouped_light`: its lights as one. */
const groupedLightOf = (group: Json, resources: HueResources) : Json => resources.linked(group, 'services', 'grouped_light')[0] ?? {};

const GROUP_VALUES: Readonly<Record<string, ValueSpec>> = {
    // On when any light is; the level only while on (v2 gives 0 for a group that is off).
    light: {
        label: 'Lights',
        gives: { kind: 'light' },
        read: (group, resources) => {
            const grouped = groupedLightOf(group, resources);
            const level = brightnessOf(grouped);
            return { switch: onOf(grouped) === true ? 'on' : 'off', ...(level !== null && level > 0 ? { level } : {}) };
        },
    },
    on: { label: 'Any light on', gives: { kind: 'onOff' }, read: (group, resources) => onOf(groupedLightOf(group, resources)) },
    allOn: {
        label: 'All lights on',
        gives: { kind: 'onOff' },
        read: (group, resources) => {
            const lights = resources.lightsOf(group);
            return lights.length === 0 ? null : lights.every((light) => onOf(light) === true);
        },
    },
    brightness: { label: 'Brightness', gives: { kind: 'level', unit: '%' }, read: (group, resources) => percentOf(groupedLightOf(group, resources)) },
};

/** A sensor service's report, else its value as of old (Signify deprecated the latter). */
const reported = (service: Json | undefined, field: string, valueField: string) : unknown => {
    const part = recordOf(service?.[field]);
    const report = recordOf(part[`${valueField}_report`]);

    return report[valueField] ?? part[valueField] ?? null;
};

const SENSOR_VALUES: Readonly<Record<SensorService, { name: string } & ValueSpec>> = {
    motion: { name: 'presence', label: 'Motion', gives: { kind: 'onOff' }, read: (service) => reported(service, 'motion', 'motion') },
    temperature: {
        name: 'temperature',
        label: 'Temperature',
        gives: { kind: 'number', unit: '°C' },
        read: (service) => {
            const value = reported(service, 'temperature', 'temperature');
            return typeof value === 'number' ? Math.round(value * 100) / 100 : null;
        },
    },
    light_level: {
        name: 'lightLevel',
        label: 'Light level',
        gives: { kind: 'number', unit: 'lx' },
        read: (service) => {
            const value = reported(service, 'light', 'light_level');
            return typeof value === 'number' ? luxOf(value) : null;
        },
    },
    button: { name: 'buttonEvent', label: 'Last button', gives: { kind: 'text' }, read: () => null },
    device_power: { name: 'battery', label: 'Battery', gives: { kind: 'number', unit: '%' }, read: (service) => recordOf(service?.power_state).battery_level ?? null },
};

/** The last press of a device's buttons, in words: the button whose report is the latest. */
function lastButtonEvent(buttons: readonly Json[]) : string | null {
    let latest: { at: string; text: string } | undefined;
    for (const button of buttons) {
        const part = recordOf(button.button);
        const report = recordOf(part.button_report);
        const event = optionalString(report.event) ?? optionalString(part.last_event);
        const at = optionalString(report.updated) ?? '';
        if (event !== undefined && (latest === undefined || at > latest.at)) {
            const number = recordOf(button.metadata).control_id;
            latest = { at, text: buttonEventText(typeof number === 'number' ? number : undefined, event) };
        }
    }

    return latest?.text ?? null;
}

/** A sensor device's values, by the services it has; the first is its own. */
function sensorValues(device: Json, resources: HueResources) : Readonly<Record<string, ValueSpec>> {
    const values: Record<string, ValueSpec> = {};
    for (const type of SENSOR_SERVICES) {
        const services = resources.linked(device, 'services', type);
        if (services.length === 0) {
            continue;
        }
        const { name, label, gives, read } = SENSOR_VALUES[type];
        values[name] = {
            label,
            gives,
            read: (each, current) => {
                const now = current.linked(each, 'services', type);
                return type === 'button' ? lastButtonEvent(now) : read(now[0] ?? {}, current);
            },
        };
    }

    return values;
}

function valuesOf(kind: HueKind, item: Json, resources: HueResources) : Readonly<Record<string, ValueSpec>> {
    return kind === 'light' ? LIGHT_VALUES : kind === 'sensor' ? sensorValues(item, resources) : GROUP_VALUES;
}

/** What a source reads of its item: its `value`, else a light's or group's whole light, a sensor's first. */
function valueNameOf(kind: HueKind, item: Json, source: SourceOptions, resources: HueResources) : string | undefined {
    const named = optionalString(source.value);
    if (named !== undefined) {
        return named;
    }

    return kind === 'sensor' ? Object.keys(sensorValues(item, resources))[0] : DEFAULT_VALUE;
}

const kindOf = (source: SourceOptions) : HueKind | undefined => (KINDS as readonly unknown[]).includes(source.kind) ? (source.kind as HueKind) : undefined;
const isSensorDevice = (device: Json, resources: HueResources) : boolean => SENSOR_SERVICES.some((type) => resources.linked(device, 'services', type).length > 0);

/** The items of a kind: lights, rooms, zones, or devices with a sensor service. */
function itemsOf(kind: HueKind, resources: HueResources) : Json[] {
    const items = kind === 'sensor' ? resources.ofType('device').filter((device) => isSensorDevice(device, resources)) : resources.ofType(kind);

    return items.sort((a, b) => (nameOf(a) ?? '').localeCompare(nameOf(b) ?? ''));
}

/**
 * The item a source names: its v2 id, or, for a source made before v2, its v1 number, found by
 * `id_v1` (HU-19). A v1 sensor was one service; its device is the item now.
 */
export function findItem(kind: HueKind, item: string, resources: HueResources) : Json | undefined {
    if (!/^\d+$/.test(item)) {
        const found = resources.get(item);
        const type = kind === 'sensor' ? 'device' : kind;

        return found?.type === type ? found : undefined;
    }
    if (kind === 'sensor') {
        const service = SENSOR_SERVICES.flatMap((type) => resources.ofType(type)).find((each) => each.id_v1 === `/sensors/${item}`);

        return resources.ownerOf(service);
    }

    return resources.ofType(kind).find((each) => each.id_v1 === `${kind === 'light' ? '/lights/' : '/groups/'}${item}`);
}

// ---- Commands -----------------------------------------------------------------------------------

const PERCENT = { kind: 'number', unit: '%', min: 0, max: 100 } as const;

/** The body of a `PUT` to a light or a `grouped_light` for a command; undefined for one it does not know. */
export function commandBody(name: string, arg: unknown, mirek = DEFAULT_MIREK) : Json | undefined {
    switch (name) {
        case 'on':
            return { on: { on: true } };
        case 'off':
            return { on: { on: false } };
        case 'setLevel': {
            const level = Number(arg);
            if (!Number.isFinite(level)) {
                throw new HueError('Brightness takes a number from 0 to 100');
            }
            return level <= 0 ? { on: { on: false } } : { on: { on: true }, dimming: { brightness: clamp(level, 1, 100) } };
        }
        case 'setColorTemperature': {
            const kelvin = Number(arg);
            if (!Number.isFinite(kelvin) || kelvin <= 0) {
                throw new HueError('Color temperature takes a number in K, such as 2700');
            }
            return { on: { on: true }, color_temperature: { mirek: clamp(Math.round(1_000_000 / kelvin), mirek.min, mirek.max) } };
        }
        case 'setColor': {
            const xy = typeof arg === 'string' ? hexToXy(arg) : undefined;
            if (!xy) {
                throw new HueError('Color takes #rrggbb, such as #ff8800');
            }
            return { on: { on: true }, color: { xy: { x: xy[0], y: xy[1] } } };
        }
        default:
            return undefined;
    }
}

/** A light's own color temperature range, in mireds. */
function mirekRangeOf(light: Json | undefined) : { min: number; max: number } {
    const schema = recordOf(recordOf(light?.color_temperature).mirek_schema);

    return typeof schema.mirek_minimum === 'number' && typeof schema.mirek_maximum === 'number' ? { min: schema.mirek_minimum, max: schema.mirek_maximum } : DEFAULT_MIREK;
}

// ---- The event stream ---------------------------------------------------------------------------

/** Server-sent events, pieces in and each event's `data` out (its lines joined), parsed as JSON. */
export class EventStreamParser {
    #text = '';

    push(piece: string) : unknown[] {
        this.#text += piece.replace(/\r\n?/g, '\n');
        const events: unknown[] = [];
        let end = this.#text.indexOf('\n\n');
        while (end >= 0) {
            const block = this.#text.slice(0, end);
            this.#text = this.#text.slice(end + 2);
            const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
            if (data !== '') {
                try {
                    events.push(JSON.parse(data));
                } catch {
                    // Not JSON: not one of the bridge's events.
                }
            }
            end = this.#text.indexOf('\n\n');
        }

        return events;
    }
}

// ---- The driver ---------------------------------------------------------------------------------

export class HueDriver implements Driver {
    #host!: Host;
    #base = '';
    #key: string | undefined;
    #bridgeId: string | undefined;
    readonly #resources = new HueResources();
    /** The types read since the driver started; the stream keeps them current. */
    readonly #loaded = new Set<string>();
    readonly #sources = new Map<string, DataSource>();
    /** What each source read when it was last notified, so that an event notifies only what it changed. */
    readonly #lastSent = new Map<string, string>();
    readonly #lastCommand = new Map<string, number>();
    #commands: Promise<unknown> = Promise.resolve();
    #lastRefresh = 0;
    #running = false;
    #streaming = false;
    #stream: HostStream | undefined;
    #disposed = false;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const address = optionalString(config.host);
        if (!address) {
            throw new Error('hue: "host" is required (the bridge, such as 192.168.1.40)');
        }

        this.#host = host;
        // Always HTTPS (HU-13), also for an address saved with v1's http://.
        this.#base = `https://${address.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`;
        this.#key = optionalString(config.key);
        this.#bridgeId = optionalString(config.bridgeId)?.toLowerCase();
    }

    register(source: DataSource) : void {
        this.#sources.set(source.id, source);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        if (this.#key === undefined) {
            for (const source of due) {
                this.#host.fail(source, PAIR_FIRST);
            }
            return;
        }

        // A connection kept before the bridge's id was (HU-14, issue #41): learned now, as its test would.
        if (this.#bridgeId === undefined) {
            try {
                this.#bridgeId = await this.#learnBridgeId();
            } catch (error) {
                for (const source of due) {
                    this.#host.fail(source, messageOf(error));
                }
                return;
            }
        }

        this.#lastRefresh = Date.now();
        this.#keepLive();

        // While the stream is up, what was read is current; only types no source read before are read.
        const types = new Set(due.flatMap((source) => TYPES_OF[kindOf(source) ?? 'light']));
        try {
            await this.#load([...types].filter((type) => !this.#streaming || !this.#loaded.has(type)));
        } catch (error) {
            for (const source of due) {
                this.#host.fail(source, messageOf(error));
            }
            return;
        }

        for (const source of due) {
            this.#notifyOrFail(source);
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const found = this.#select(source);

        return 'value' in found ? [{ value: found.value }] : null;
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const kind = source ? kindOf(source) : undefined;
        const id = optionalString(source?.item);
        if (!kind || kind === 'sensor' || id === undefined) {
            return false;
        }
        await this.#load(TYPES_OF[kind].filter((type) => !this.#loaded.has(type)));
        const item = findItem(kind, id, this.#resources);
        if (!item) {
            throw new HueError(`There is no ${KIND_LABELS[kind].toLowerCase()} ${id} on the bridge any more.`);
        }

        let target: { type: string; id: string };
        let body: Json;
        if (name === 'scene') {
            if (kind === 'light') {
                return false;
            }
            const scene = await this.#sceneFor(item, optionalString(arg));
            target = { type: 'scene', id: String(scene.id) };
            body = { recall: { action: 'active' } };
        } else {
            const known = commandBody(name, arg, kind === 'light' ? mirekRangeOf(item) : DEFAULT_MIREK);
            if (!known) {
                return false;
            }
            const grouped = kind === 'light' ? item : groupedLightOf(item, this.#resources);
            if (typeof grouped.id !== 'string') {
                throw new HueError(`${nameOf(item) ?? id} has no lights to set`);
            }
            target = { type: kind === 'light' ? 'light' : 'grouped_light', id: grouped.id };
            body = known;
        }

        await this.#paced(target.type, () => this.#request('PUT', `/clip/v2/resource/${target.type}/${target.id}`, body));

        // The tiles show the change at once: what changed read again, and its sources told.
        try {
            await this.#load(target.type === 'scene' ? TYPES_OF[kind] : [target.type]);
            this.#notifyChanged();
            this.#host.notify(source!);
        } catch {
            // The stream or the next refresh brings it.
        }

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'kind') {
            await this.#load(KINDS.flatMap((kind) => TYPES_OF[kind]));

            return KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind], detail: `${itemsOf(kind, this.#resources).length} on the bridge` }));
        }

        const kind = kindOf(chosen);
        if (parameter === 'item') {
            if (!kind) {
                throw new Error('choose what first: a light, a room, a zone or a sensor');
            }
            await this.#load([...TYPES_OF[kind], ...(kind === 'light' ? ['room'] : [])]);

            return itemsOf(kind, this.#resources).map((item) => this.#itemChoice(kind, item));
        }
        if (parameter === 'value') {
            const item = kind ? await this.#itemFor(kind, optionalString(chosen.item)) : undefined;
            if (!kind || !item) {
                throw new Error('choose one first');
            }

            return Object.entries(valuesOf(kind, item, this.#resources)).map(([value, spec]) => ({ value, label: spec.label, detail: valueDetail(spec.read(item, this.#resources), spec), gives: spec.gives }));
        }

        return [];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const kind = kindOf(options);
        const item = kind ? await this.#itemFor(kind, optionalString(options.item)) : undefined;
        if (!kind || !item) {
            return { commands: [] };
        }

        const spec = valuesOf(kind, item, this.#resources)[valueNameOf(kind, item, options, this.#resources) ?? ''];
        const commands: CommandInfo[] = [];
        if (kind !== 'sensor') {
            // A light offers what it can do; a room or zone what its lights may.
            const can = (part: string) : boolean => kind !== 'light' || isRecord(item[part]);
            const mirek = kind === 'light' ? mirekRangeOf(item) : DEFAULT_MIREK;
            commands.push({ name: 'on', label: 'On' }, { name: 'off', label: 'Off' });
            if (can('dimming')) {
                commands.push({ name: 'setLevel', label: 'Brightness', argument: PERCENT });
            }
            if (can('color_temperature')) {
                commands.push({ name: 'setColorTemperature', label: 'Color temperature', argument: { kind: 'number', unit: 'K', min: Math.round(1_000_000 / mirek.max), max: Math.round(1_000_000 / mirek.min) } });
            }
            if (can('color')) {
                commands.push({ name: 'setColor', label: 'Color', argument: { kind: 'text' } });
            }
        }
        if (kind === 'room' || kind === 'zone') {
            await this.#load(['scene']);
            const scenes = this.#scenesOf(item).map((scene) => ({ value: String(scene.id), label: nameOf(scene) ?? String(scene.id) }));
            commands.push({ name: 'scene', label: 'Scene', argument: { kind: 'text', values: scenes } });
        }

        const label = nameOf(item);

        return { ...(spec ? { gives: spec.gives } : {}), ...(label ? { label } : {}), commands };
    }

    async test() : Promise<TestResult> {
        try {
            // The bridge id, learned once from a bridge Signify signed (HU-14), and checked after that.
            const config = await this.#bridgeConfig();
            const id = optionalString(config.bridgeid)?.toLowerCase();
            if (id === undefined) {
                return { ok: false, reason: 'The bridge did not say its id.' };
            }
            if (this.#bridgeId !== undefined && id !== this.#bridgeId) {
                return { ok: false, reason: 'This is another bridge than the one this connection was made for.' };
            }
            const learned = this.#bridgeId === undefined;
            this.#bridgeId = id;
            const name = optionalString(config.name) ?? 'the bridge';

            if (this.#key === undefined) {
                const key = await this.#pair();
                if (typeof key !== 'string') {
                    return key;
                }
                this.#key = key;

                return { ok: true, detail: `Connected to ${name}. Add the connection to keep it.`, config: { key, bridgeId: id } };
            }

            const bridge = await this.#host.fetch(`${this.#base}/clip/v2/resource/bridge`, this.#init('GET'));
            if (bridge.status === 404) {
                return { ok: false, reason: 'This is a first-generation, round Hue Bridge. Tilez needs the square one.' };
            }
            this.#check(bridge.status, await bridge.text(), '/clip/v2/resource/bridge');
            await this.#load(KINDS.flatMap((kind) => TYPES_OF[kind]));
            const [lights, rooms, zones, sensors] = KINDS.map((kind) => itemsOf(kind, this.#resources).length);

            return {
                ok: true,
                detail: `${name}: ${lights} lights, ${rooms} rooms, ${zones} zones, ${sensors} sensors.`,
                ...(learned ? { config: { bridgeId: id } } : {}),
            };
        } catch (error) {
            return { ok: false, reason: messageOf(error), ...(error instanceof KeyUnknownError ? { needsPairing: true as const } : {}) };
        }
    }

    async dispose() : Promise<void> {
        this.#disposed = true;
        await this.#stream?.close().catch(() => {
            // Already closed.
        });
    }

    // ---- Requests -------------------------------------------------------------------------------

    /** Trust in the bridge: Signify's roots, and its id once known (any name Signify signed until then). */
    #tls() : HostTls {
        return this.#bridgeId === undefined ? { ca: [...HUE_ROOT_CERTIFICATES], anyName: true } : { ca: [...HUE_ROOT_CERTIFICATES], serverName: this.#bridgeId };
    }

    #init(method: string, body?: Json) : { method: string; headers: Record<string, string>; body?: string; timeoutMs: number; tls: HostTls } {
        return {
            method,
            headers: { ...(this.#key !== undefined ? { 'hue-application-key': this.#key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
            timeoutMs: REQUEST_TIMEOUT_MS,
            tls: this.#tls(),
        };
    }

    /** What a v2 answer's status and errors say; throws for any but success. */
    #check(status: number, text: string, path: string) : Json {
        let answer: Json = {};
        try {
            answer = recordOf(JSON.parse(text));
        } catch {
            // Not JSON: the status says it.
        }
        const errors = Array.isArray(answer.errors) ? answer.errors.map((error) => optionalString(recordOf(error).description)).filter(Boolean) : [];
        if (status === 403 || status === 401) {
            throw new KeyUnknownError('The bridge no longer knows Tilez. Connect again.');
        }
        if (status === 429) {
            throw new HueError('The bridge is asked too much at once; it is tried again.');
        }
        if (status < 200 || status >= 300 || errors.length > 0) {
            throw new HueError(errors.length > 0 ? `The bridge refused it: ${errors.join('; ')}` : `The bridge answered ${status} for ${path}`);
        }

        return answer;
    }

    async #request(method: string, path: string, body?: Json) : Promise<Json> {
        if (this.#key === undefined) {
            throw new HueError(PAIR_FIRST);
        }
        const response = await this.#host.fetch(`${this.#base}${path}`, this.#init(method, body));

        return this.#check(response.status, await response.text(), path);
    }

    /** Reads every resource of these types (HU-16). */
    async #load(types: readonly string[]) : Promise<void> {
        for (const type of new Set(types)) {
            const answer = await this.#request('GET', `/clip/v2/resource/${type}`);
            this.#resources.replace(type, Array.isArray(answer.data) ? answer.data.filter(isRecord) : []);
            this.#loaded.add(type);
        }
    }

    /** The bridge's `/api/config`, which needs no key: its id and name. */
    async #bridgeConfig() : Promise<Json> {
        const response = await this.#host.fetch(`${this.#base}/api/config`, { timeoutMs: REQUEST_TIMEOUT_MS, tls: { ca: [...HUE_ROOT_CERTIFICATES], anyName: true } });
        if (!response.ok) {
            throw new HueError(`The bridge answered ${response.status} for /api/config`);
        }

        return recordOf(await response.json());
    }

    /**
     * The bridge's id, from a bridge Signify signed (HU-14), for a connection that has none: one kept
     * before the id was, so that it works without a test (issue #41). Not kept in the dashboard: a
     * test does that, when the connection is edited.
     */
    async #learnBridgeId() : Promise<string> {
        const id = optionalString((await this.#bridgeConfig()).bridgeid)?.toLowerCase();

        if (id === undefined) {
            throw new HueError('The bridge did not say its id.');
        }

        return id;
    }

    /** Asks the bridge for a key (HU-3, HU-15): given within 30 s of its link button being pressed. */
    async #pair() : Promise<string | TestResult> {
        const response = await this.#host.fetch(`${this.#base}/api`, {
            ...this.#init('POST'),
            headers: { 'content-type': 'application/json' },
            // How the bridge's app lists it: "casa#dashboard".
            body: JSON.stringify({ devicetype: 'casa#dashboard' }),
        });
        const answer: unknown = await response.json();
        const first = Array.isArray(answer) ? recordOf(answer[0]) : {};
        const error = recordOf(first.error);
        if (error.type === 101) {
            // Not yet (DS-4): a setup flow asks again until the button is pressed (HU-24).
            return { ok: false, reason: 'Press the link button on the bridge, then test again within 30 seconds.', waiting: true };
        }
        if (isRecord(first.error)) {
            return { ok: false, reason: `The bridge refused it: ${String(error.description ?? `error ${String(error.type)}`)}` };
        }

        return optionalString(recordOf(first.success).username) ?? { ok: false, reason: 'The bridge gave no key.' };
    }

    /** Runs commands one after another, each type no sooner than Signify's limit allows (HU-20). */
    #paced<T>(type: string, send: () => Promise<T>) : Promise<T> {
        const run = async () : Promise<T> => {
            const wait = (this.#lastCommand.get(type) ?? 0) + (COMMAND_GAP_MS[type] ?? 0) - Date.now();
            if (wait > 0) {
                await this.#host.sleep(wait);
            }
            this.#lastCommand.set(type, Date.now());

            return send();
        };
        const result = this.#commands.then(run, run);
        this.#commands = result.catch(() => undefined);

        return result;
    }

    // ---- The event stream (HU-18) ---------------------------------------------------------------

    #isLive() : boolean {
        return !this.#disposed && Date.now() - this.#lastRefresh < IDLE_MS;
    }

    #keepLive() : void {
        if (this.#running) {
            return;
        }
        this.#running = true;
        void this.#run().finally(() => {
            this.#running = false;
        });
    }

    async #run() : Promise<void> {
        let retryMs = FIRST_RETRY_MS;
        while (this.#isLive()) {
            try {
                await this.#listen();
                retryMs = FIRST_RETRY_MS;
            } catch (error) {
                this.#host.log(`event stream: ${messageOf(error)}; again in ${retryMs / 1000} s`);
            }
            if (!this.#isLive()) {
                break;
            }
            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }
    }

    /** One stream: open, read everything again, apply events until it closes or nothing uses it. */
    async #listen() : Promise<void> {
        const stream = await this.#host.stream(`${this.#base}/eventstream/clip/v2`, {
            ...this.#init('GET'),
            headers: { ...this.#init('GET').headers, accept: 'text/event-stream' },
            timeoutMs: STREAM_TIMEOUT_MS,
        });
        if (stream.status !== 200) {
            await stream.close();
            this.#check(stream.status, '', '/eventstream/clip/v2');
            throw new HueError(`the event stream answered ${stream.status}`);
        }

        this.#stream = stream;
        let closed = false;
        const closing = new Promise<void>((resolve) => {
            stream.onClose(() => {
                closed = true;
                resolve();
            });
        });
        const parser = new EventStreamParser();
        const decoder = new TextDecoder();
        stream.onData((data) => {
            for (const events of parser.push(decoder.decode(data, { stream: true }))) {
                this.#apply(events);
            }
        });

        try {
            // What changed while there was no stream.
            await this.#load([...this.#loaded]);
            this.#streaming = true;
            this.#notifyChanged();

            while (!closed) {
                if (!this.#isLive()) {
                    await stream.close();
                    break;
                }
                await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
            }
            await closing;
        } finally {
            this.#streaming = false;
            this.#stream = undefined;
            if (!closed) {
                // The reading again failed: the stream goes too, and the loop opens both again.
                await stream.close().catch(() => {
                    // Already closed.
                });
            }
        }
    }

    /** One message of the stream: a list of events, each with the resources it is about. */
    #apply(events: unknown) : void {
        for (const event of Array.isArray(events) ? events : []) {
            if (isRecord(event) && typeof event.type === 'string' && Array.isArray(event.data)) {
                this.#resources.apply(event.type, event.data.filter(isRecord), this.#loaded);
            }
        }
        this.#notifyChanged();
    }

    /** Tells the host about every source whose reading changed since it was last told. */
    #notifyChanged() : void {
        for (const source of this.#sources.values()) {
            const found = this.#select(source);
            const now = JSON.stringify(found);
            if ('value' in found && now !== this.#lastSent.get(source.id)) {
                this.#lastSent.set(source.id, now);
                this.#host.notify(source);
            }
        }
    }

    // ---- Items ----------------------------------------------------------------------------------

    #itemChoice(kind: HueKind, item: Json) : Choice {
        const values = valuesOf(kind, item, this.#resources);
        // Said as on or off: the whole light, the default, says too much for a line.
        const own = values[kind === 'sensor' ? (valueNameOf(kind, item, {}, this.#resources) ?? '') : 'on'];
        const now = own?.read(item, this.#resources);
        const device = kind === 'light' ? this.#resources.ownerOf(item) : kind === 'sensor' ? item : undefined;
        const room = kind === 'light' ? this.#resources.ofType('room').find((each) => this.#resources.linked(each, 'children', 'device').some((child) => child.id === device?.id)) : undefined;
        const detail = [
            optionalString(recordOf(device?.product_data).product_name) ?? (kind === 'room' || kind === 'zone' ? `${this.#resources.lightsOf(item).length} lights` : undefined),
            nameOf(room),
            own && now !== null && now !== undefined ? `now ${describeValue(now, own.gives.unit)}` : undefined,
        ].filter(Boolean).join(' · ');

        return { value: String(item.id), label: nameOf(item) ?? `${KIND_LABELS[kind]} ${String(item.id)}`, detail, offers: [...new Set(Object.values(values).map((each) => each.gives.kind))] };
    }

    async #itemFor(kind: HueKind, id: string | undefined) : Promise<Json | undefined> {
        if (id === undefined) {
            return undefined;
        }
        await this.#load(TYPES_OF[kind]);

        return findItem(kind, id, this.#resources);
    }

    /** A room's or zone's scenes, by name. */
    #scenesOf(group: Json) : Json[] {
        return this.#resources.ofType('scene')
            .filter((scene) => recordOf(scene.group).rid === group.id)
            .sort((a, b) => (nameOf(a) ?? '').localeCompare(nameOf(b) ?? ''));
    }

    /** The scene a command names: its v2 id, its v1 id (a status tile made before v2), or its name. */
    async #sceneFor(group: Json, wanted: string | undefined) : Promise<Json> {
        if (wanted === undefined) {
            throw new HueError('Scene takes one of the room\'s scenes');
        }
        await this.#load(['scene']);
        const scene = this.#scenesOf(group).find((each) => each.id === wanted || each.id_v1 === `/scenes/${wanted}` || nameOf(each) === wanted);
        if (!scene) {
            throw new HueError(`${nameOf(group) ?? 'The room'} has no scene ${wanted}`);
        }

        return scene;
    }

    #select(source: SourceOptions) : { value: unknown } | { problem: string } {
        const kind = kindOf(source);
        const id = optionalString(source.item);
        if (!kind || id === undefined) {
            return { problem: 'choose a light, a room, a zone or a sensor' };
        }
        if (!TYPES_OF[kind].every((type) => this.#loaded.has(type))) {
            return { problem: 'not read yet' };
        }
        const item = findItem(kind, id, this.#resources);
        if (!item) {
            return { problem: `There is no ${KIND_LABELS[kind].toLowerCase()} ${id} on the bridge any more.` };
        }
        const name = valueNameOf(kind, item, source, this.#resources);
        if (name !== undefined && V1_ONLY[name]) {
            return { problem: `Hue's v2 API has no ${V1_ONLY[name]}.` };
        }
        const spec = name === undefined ? undefined : valuesOf(kind, item, this.#resources)[name];
        if (!spec) {
            return { problem: `${nameOf(item) ?? id} has no ${name ?? 'value'}` };
        }

        return { value: spec.read(item, this.#resources) };
    }

    #notifyOrFail(source: DataSource) : void {
        const found = this.#select(source);
        if ('problem' in found) {
            this.#host.fail(source, found.problem);
        } else {
            this.#lastSent.set(source.id, JSON.stringify(found));
            this.#host.notify(source);
        }
    }
}

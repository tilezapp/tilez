import {
    FLOW_PARAMETER,
    START_COMMAND,
    describeValue,
    kindOfValue,
    type Choice,
    type CommandArgument,
    type CommandInfo,
    type DataSource,
    type Driver,
    type DriverDevice,
    type Host,
    type HostWebSocket,
    type Reading,
    type Role,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { bytesToBase64, hexToHsv, hsvToHex } from '@tilez/util';

// A Homey Pro through its local API (docs/specs/homey-driver.md): plain HTTP with the API key as a
// bearer token.
//
// - A refresh reads every device (`/api/manager/devices/device/`); a source names its `device` and,
//   optionally, a `capability`. The whole device is its capabilities' values, and for a light the
//   light tile's record (light-tile.md LT-1).
// - A device's pictures and live videos (a camera's, HO-14) are named as capabilities that Homey's
//   are not: `image:<id>`, its picture fetched with the key at each refresh and given as a `data:`
//   URL, as Home Assistant's (HA-7); `video:<id>`, the stream's address Homey's videos manager gives
//   (an RTSP address for UniFi Protect's cameras), asked for at each refresh.
// - While the runtime keeps refreshing, Homey's realtime socket (socket.io over a WebSocket, spoken
//   by hand: Engine.IO 4) reports each capability's change as it happens. It is closed after
//   `IDLE_MS` without a refresh, and reconnects with back-off. The refresh stays as a fallback.
// - Commands set capabilities (`PUT …/capability/<id>`): the light commands every driver takes
//   (LT-4), the thermostat tile's `set_setpoint`, and each capability the device can set, by its id.
// - A source that names one of Homey's logic variables (HO-17) has `variables` as its device and the
//   variable's id as its capability; the form asks for a device or a variable first. They are read
//   only while a source names them, live through the socket, and set with `set`.
// - A source that names a `flow` instead of a device (HO-21) starts it, with `start`, and has nothing
//   to read. The flows are read for the editor and at a tap, never at a refresh.

/** No refresh for this long: nothing uses the hub, so the socket is closed. */
export const IDLE_MS = 120_000;
const WATCH_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** A camera's picture can take a while: the camera's app makes it when asked. */
const PICTURE_TIMEOUT_MS = 20_000;

/** A source's `capability` that names a picture or a live video of the device, not a capability (HO-14). */
export const IMAGE = 'image:';
export const VIDEO = 'video:';

/** A source's `device` that names the Homey's logic variables, not a device (HO-17): Homey's device ids are UUIDs. */
export const VARIABLES = 'variables';

/** Homey's `light_temperature` runs from cool (0) to warm (1), without kelvin: these ends (HO-3). */
export const WHITE = { warm: 2200, cool: 6500 } as const;

interface Capability {
    value: unknown;
    type?: string | undefined;
    units?: string | undefined;
    min?: number | undefined;
    max?: number | undefined;
    step?: number | undefined;
    title?: string | undefined;
    setable?: boolean | undefined;
    getable?: boolean | undefined;
    values?: { id: string; title: string }[] | undefined;
}

interface Device {
    id: string;
    name: string;
    zone: string | undefined;
    class: string | undefined;
    /** What a socket has plugged in, where the user said (`light`). */
    virtualClass: string | undefined;
    /** By id, in Homey's order. */
    capabilities: Map<string, Capability>;
    available: boolean;
    unavailableMessage: string | undefined;
    /** Its pictures (a camera's picture, a speaker's album art), by the id the device gives them. */
    images: Picture[];
    /** Its live videos that have an address. */
    videos: Video[];
}

interface Picture {
    id: string;
    title: string | undefined;
    /** `camera` or `media`. */
    type: string | undefined;
    /** Where Homey serves it (`/api/image/<id>`), with the key. */
    url: string;
}

interface Video {
    id: string;
    title: string | undefined;
    /** Its id in Homey's videos manager, which gives its address. */
    videoId: string;
}

/** The kinds of video Homey gives an address for; not WebRTC, which needs an offer and an answer. */
const ADDRESSED_VIDEOS: ReadonlySet<string> = new Set(['rtsp', 'hls']);

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) : string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const number = (value: unknown) : number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const clamp01 = (value: number) : number => Math.min(1, Math.max(0, value));
const records = (value: unknown) : Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

function picturesOf(raw: unknown) : Picture[] {
    return records(raw).flatMap((each) => {
        const id = text(each.id);
        const url = isRecord(each.imageObj) ? text(each.imageObj.url) : undefined;

        return id !== undefined && url !== undefined ? [{ id, title: text(each.title), type: text(each.type), url }] : [];
    });
}

function videosOf(raw: unknown) : Video[] {
    return records(raw).flatMap((each) => {
        const id = text(each.id);
        const video = isRecord(each.videoObj) ? each.videoObj : undefined;
        const videoId = text(video?.id);

        return id !== undefined && videoId !== undefined && ADDRESSED_VIDEOS.has(text(video?.type) ?? '') ? [{ id, title: text(each.title), videoId }] : [];
    });
}

function capabilityOf(raw: unknown) : Capability {
    const item = isRecord(raw) ? raw : {};
    const values = Array.isArray(item.values)
        ? item.values.flatMap((each) => (isRecord(each) && typeof each.id === 'string' ? [{ id: each.id, title: text(each.title) ?? each.id }] : []))
        : undefined;

    return {
        value: item.value ?? null,
        type: text(item.type),
        units: text(item.units),
        min: number(item.min),
        max: number(item.max),
        step: number(item.step),
        title: text(item.title),
        setable: typeof item.setable === 'boolean' ? item.setable : undefined,
        getable: typeof item.getable === 'boolean' ? item.getable : undefined,
        values,
    };
}

/** A device as Homey lists it, or undefined for anything else. */
export function deviceOf(raw: unknown) : Device | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string') {
        return undefined;
    }
    const objects = isRecord(raw.capabilitiesObj) ? raw.capabilitiesObj : {};
    const order = Array.isArray(raw.capabilities) ? raw.capabilities.filter((id): id is string => typeof id === 'string') : Object.keys(objects);

    return {
        id: raw.id,
        name: text(raw.name) ?? raw.id,
        zone: text(raw.zone),
        class: text(raw.class),
        virtualClass: text(raw.virtualClass),
        capabilities: new Map(order.filter((id) => id in objects).map((id) => [id, capabilityOf(objects[id])])),
        available: raw.available !== false,
        unavailableMessage: text(raw.unavailableMessage),
        images: picturesOf(raw.images),
        videos: videosOf(raw.videos),
    };
}

const kelvinOf = (temperature: number) : number => Math.round(WHITE.cool - clamp01(temperature) * (WHITE.cool - WHITE.warm));
const temperatureOf = (kelvin: number) : number => clamp01((WHITE.cool - kelvin) / (WHITE.cool - WHITE.warm));

/**
 * What the device is (device-roles.md §3): a light by its class, or by what a socket has plugged in;
 * a thermostat by its class, or by a set point beside a temperature.
 */
function roleOf(device: Device) : Role | undefined {
    const kind = device.virtualClass ?? device.class;
    if (kind === 'light') {
        return 'light';
    }
    if (kind === 'thermostat' || (device.capabilities.has('target_temperature') && device.capabilities.has('measure_temperature'))) {
        return 'thermostat';
    }

    return undefined;
}

/**
 * The whole device (HO-3): its capabilities' values by id; for something that switches or dims,
 * the light tile's record: `switch`, `level`, `colorTemperature`, `color`, `colorMode` (LT-1); for a
 * thermostat its role's: `temperature`, `setpoint`, `mode`, `humidity`, `unit` (DR-5).
 */
export function deviceRecord(device: Device) : Record<string, unknown> {
    const record: Record<string, unknown> = {};
    for (const [id, capability] of device.capabilities) {
        if (capability.getable !== false) {
            record[id] = capability.value;
        }
    }
    const value = (id: string) : unknown => device.capabilities.get(id)?.value;
    if (device.capabilities.has('onoff')) {
        record.switch = value('onoff') === true ? 'on' : value('onoff') === false ? 'off' : null;
    }
    const dim = number(value('dim'));
    if (dim !== undefined) {
        record.level = Math.round(dim * 100);
    }
    const temperature = number(value('light_temperature'));
    if (temperature !== undefined) {
        record.colorTemperature = kelvinOf(temperature);
    }
    const hue = number(value('light_hue'));
    const saturation = number(value('light_saturation'));
    if (hue !== undefined && saturation !== undefined) {
        record.color = hsvToHex({ h: hue * 360, s: saturation, v: 1 });
    }
    const mode = value('light_mode');
    if (mode === 'color' || mode === 'temperature') {
        record.colorMode = mode === 'color' ? 'RGB' : 'CT';
    }
    if (roleOf(device) === 'thermostat') {
        Object.assign(record, thermostatOf(device));
    }

    return record;
}

/** A thermostat's role record (DR-5). Homey has one set point, and says nothing of heating or cooling. */
function thermostatOf(device: Device) : Record<string, unknown> {
    const value = (id: string) : unknown => device.capabilities.get(id)?.value;
    const mode = text(value('thermostat_mode'));
    const humidity = number(value('measure_humidity'));

    return {
        temperature: number(value('measure_temperature')) ?? null,
        setpoint: number(value('target_temperature')) ?? null,
        ...(mode ? { mode } : {}),
        ...(humidity !== undefined ? { humidity } : {}),
        unit: device.capabilities.get('target_temperature')?.units === '°F' ? '°F' : '°C',
    };
}

/** A capability's value as a source reads it: `dim` as a percentage, the others as they are. */
const valueOf = (id: string, capability: Capability) : unknown => (id === 'dim' && typeof capability.value === 'number' ? Math.round(capability.value * 100) : capability.value);

/** What a capability gives (HO-3). */
function givesOf(id: string, capability: Capability) : ValueInfo | undefined {
    if (id === 'onoff' || capability.type === 'boolean') {
        return { kind: 'onOff' };
    }
    if (id === 'dim') {
        return { kind: 'level', unit: '%' };
    }
    if (capability.type === 'number') {
        return capability.units ? { kind: 'number', unit: capability.units } : { kind: 'number' };
    }
    if (capability.type === 'enum' || capability.type === 'string') {
        return { kind: 'text' };
    }

    return kindOfValue(capability.value, capability.units);
}

/** A capability's argument as a command, from its type (HO-4). */
function argumentOf(capability: Capability) : CommandArgument | undefined {
    if (capability.type === 'number') {
        return {
            kind: 'number',
            ...(capability.units ? { unit: capability.units } : {}),
            ...(capability.min !== undefined ? { min: capability.min } : {}),
            ...(capability.max !== undefined ? { max: capability.max } : {}),
            ...(capability.step !== undefined ? { step: capability.step } : {}),
        };
    }
    if (capability.type === 'enum' && capability.values) {
        return { kind: 'text', values: capability.values.map((each) => ({ value: each.id, label: each.title })) };
    }
    if (capability.type === 'boolean' && capability.getable !== false) {
        return { kind: 'text', values: [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }] };
    }
    if (capability.type === 'string') {
        return { kind: 'text' };
    }

    // A button: it takes nothing.
    return undefined;
}

const setable = (device: Device, id: string) : boolean => device.capabilities.get(id)?.setable === true;

/** Capabilities a command sets at once rather than one after the other. */
const TOGETHER: ReadonlySet<string> = new Set(['light_hue', 'light_saturation']);

/** The commands a device takes (HO-4): the light's and the thermostat's where it has them, then each capability it can set. */
export function commandsOf(device: Device) : CommandInfo[] {
    const commands: CommandInfo[] = [];
    if (setable(device, 'onoff')) {
        commands.push({ name: 'on' }, { name: 'off' });
    }
    if (setable(device, 'dim')) {
        commands.push({ name: 'setLevel', argument: { kind: 'number', unit: '%', min: 0, max: 100 } });
    }
    if (setable(device, 'light_temperature')) {
        commands.push({ name: 'setColorTemperature', argument: { kind: 'number', unit: 'K', min: WHITE.warm, max: WHITE.cool } });
    }
    if (setable(device, 'light_hue') && setable(device, 'light_saturation')) {
        commands.push({ name: 'setColor', argument: { kind: 'text' } });
    }
    const target = device.capabilities.get('target_temperature');
    if (target?.setable) {
        commands.push({ name: 'set_setpoint', label: 'Set the set point', argument: argumentOf(target) ?? { kind: 'number' } });
    }
    const mode = device.capabilities.get('thermostat_mode');
    if (mode?.setable) {
        commands.push({ name: 'set_mode', label: 'Set the mode', argument: argumentOf(mode) ?? { kind: 'text' } });
    }
    for (const [id, capability] of device.capabilities) {
        if (capability.setable) {
            const argument = argumentOf(capability);
            commands.push({ name: id, ...(capability.title ? { label: capability.title } : {}), ...(argument ? { argument } : {}) });
        }
    }

    return commands;
}

/** The capabilities a command sets, in order; undefined for a command the device does not take. */
export function writesOf(device: Device, name: string, arg: unknown) : [string, unknown][] | undefined {
    const withMode = (mode: 'color' | 'temperature') : [string, unknown][] => (setable(device, 'light_mode') ? [['light_mode', mode]] : []);
    switch (name) {
        case 'on':
        case 'off':
            return setable(device, 'onoff') ? [['onoff', name === 'on']] : undefined;
        case 'setLevel': {
            const level = Number(arg);
            if (!setable(device, 'dim') || !Number.isFinite(level)) {
                return undefined;
            }
            return level <= 0 && setable(device, 'onoff') ? [['onoff', false]] : [['dim', clamp01(level / 100)]];
        }
        case 'setColorTemperature': {
            const kelvin = Number(arg);
            return setable(device, 'light_temperature') && Number.isFinite(kelvin) ? [...withMode('temperature'), ['light_temperature', temperatureOf(kelvin)]] : undefined;
        }
        // The thermostat tile's command (tiles.md TP-6), as the Anna and the demo take it.
        case 'set_setpoint': {
            const setpoint = Number(arg);
            if (!setable(device, 'target_temperature')) {
                return undefined;
            }
            if (!Number.isFinite(setpoint)) {
                throw new Error('set_setpoint takes a number of degrees');
            }
            return [['target_temperature', setpoint]];
        }
        // The thermostat role's (device-roles.md DR-6).
        case 'set_mode':
            return setable(device, 'thermostat_mode') ? [['thermostat_mode', arg]] : undefined;
        case 'setColor': {
            if (!setable(device, 'light_hue') || !setable(device, 'light_saturation')) {
                return undefined;
            }
            const hsv = typeof arg === 'string' ? hexToHsv(arg) : undefined;
            if (!hsv) {
                throw new Error('setColor takes a color as #rrggbb');
            }
            return [...withMode('color'), ['light_hue', Math.round((hsv.h / 360) * 1000) / 1000], ['light_saturation', Math.round(hsv.s * 1000) / 1000]];
        }
        default: {
            const capability = device.capabilities.get(name);
            if (!capability?.setable) {
                return undefined;
            }
            const value = capability.type === 'number' ? Number(arg) : capability.type === 'boolean' ? (capability.getable === false ? true : arg === true || arg === 'true') : String(arg);
            if (typeof value === 'number' && !Number.isFinite(value)) {
                throw new Error(`${name} takes a number`);
            }
            return [[name, value]];
        }
    }
}

const deviceIdOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.device);
const flowIdOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.flow);
const capabilityIdOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.capability);

/** The picture a source's `capability` names (`image:<id>`), if it names one of the device's. */
const pictureOf = (device: Device, capability: string | undefined) : Picture | undefined =>
    (capability?.startsWith(IMAGE) ? device.images.find((each) => each.id === capability.slice(IMAGE.length)) : undefined);
/** The live video a source's `capability` names (`video:<id>`), if it names one of the device's. */
const videoOf = (device: Device, capability: string | undefined) : Video | undefined =>
    (capability?.startsWith(VIDEO) ? device.videos.find((each) => each.id === capability.slice(VIDEO.length)) : undefined);
/** Whether the device has what a source's `capability` names: a capability, a picture or a live video. */
const hasValue = (device: Device, capability: string) : boolean =>
    device.capabilities.has(capability) || pictureOf(device, capability) !== undefined || videoOf(device, capability) !== undefined;
/** Where a picture's or a video's reading is kept: by device and what it names. */
const mediaKey = (device: string, capability: string) : string => `${device}\n${capability}`;

/** The choices for a device's pictures and live videos (HO-14): the videos first, as Home Assistant's. */
function mediaChoices(device: Device) : Choice[] {
    const videos = device.videos.map((video) : Choice => ({
        value: `${VIDEO}${video.id}`,
        label: device.videos.length === 1 ? 'Live video' : `Live video: ${video.title ?? video.id}`,
        detail: 'the camera\'s stream, for the video tile',
        gives: { kind: 'video' },
    }));
    // A camera's picture is titled with the device's name: called what it is.
    const cameraPictures = device.images.filter((each) => each.type === 'camera').length;
    const pictures = device.images.map((picture) : Choice => ({
        value: `${IMAGE}${picture.id}`,
        label: picture.type === 'camera' && cameraPictures === 1 ? 'Picture' : (picture.title ?? picture.id),
        detail: picture.type === 'camera' ? 'the camera\'s picture now, for the image tile' : 'a picture, for the image tile',
        gives: { kind: 'image' },
    }));

    return [...videos, ...pictures];
}

// ---- Logic variables (HO-17 to HO-20) --------------------------------------------------------------

interface Variable {
    id: string;
    name: string;
    /** `number`, `boolean` or `string`. */
    type: string | undefined;
    value: unknown;
}

/** A logic variable as Homey lists it, or undefined for anything else. */
export function variableOf(raw: unknown) : Variable | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string') {
        return undefined;
    }

    return { id: raw.id, name: text(raw.name) ?? raw.id, type: text(raw.type), value: raw.value ?? null };
}

/** What a variable gives (HO-18). */
function variableGives(variable: Variable) : ValueInfo | undefined {
    switch (variable.type) {
        case 'number':
            return { kind: 'number' };

        case 'boolean':
            return { kind: 'onOff' };

        case 'string':
            return { kind: 'text' };

        default:
            return kindOfValue(variable.value, undefined);
    }
}

/** The commands a variable takes (HO-19): `set`, by its type; a yes or no one `on` and `off` too, for a switch tile. */
export function variableCommandsOf(variable: Variable) : CommandInfo[] {
    switch (variable.type) {
        case 'number':
            return [{ name: 'set', label: 'Set the variable', argument: { kind: 'number' } }];

        case 'boolean':
            return [
                { name: 'on' },
                { name: 'off' },
                { name: 'set', label: 'Set the variable', argument: { kind: 'text', values: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] } },
            ];

        case 'string':
            // Without a text, it is emptied.
            return [{ name: 'set', label: 'Set the variable', argument: { kind: 'text', isOptional: true } }];

        default:
            return [];
    }
}

/** The value a command sets a variable to; undefined for a command it does not take. */
export function variableWriteOf(variable: Variable, name: string, arg: unknown) : unknown {
    if (variable.type === 'boolean' && (name === 'on' || name === 'off')) {
        return name === 'on';
    }
    if (name !== 'set') {
        return undefined;
    }

    switch (variable.type) {
        case 'number': {
            const value = typeof arg === 'string' && arg.trim() === '' ? Number.NaN : Number(arg);
            if (!Number.isFinite(value)) {
                throw new Error(`${variable.name} takes a number`);
            }

            return value;
        }

        case 'boolean':
            if (arg !== true && arg !== false && arg !== 'true' && arg !== 'false') {
                throw new Error(`${variable.name} takes true or false`);
            }

            return arg === true || arg === 'true';

        case 'string':
            return arg === undefined || arg === null ? '' : String(arg);

        default:
            return undefined;
    }
}

/** The variables whole (no `capability`): each one's value by its name. */
const variablesRecord = (variables: ReadonlyMap<string, Variable>) : Record<string, unknown> =>
    Object.fromEntries([...variables.values()].map((variable) => [variable.name, variable.value]));

/** Homey keeps its flows and its advanced flows apart, each with a call of its own to start one. */
type FlowKind = 'flow' | 'advancedflow';

interface Flow {
    id: string;
    name: string;
    kind: FlowKind;
    folder: string | undefined;
}

/** A flow as Homey lists it, where it can be started (HO-22): one that needs a tag from its trigger cannot. */
function flowOf(raw: unknown, kind: FlowKind) : Flow | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string' || raw.triggerable !== true || raw.enabled === false) {
        return undefined;
    }

    return { id: raw.id, name: text(raw.name) ?? raw.id, kind, folder: text(raw.folder) };
}

/** The Homey refused the API key (401, 403): a new key fixes it (HO-9, DS-4). */
class KeyRefusedError extends Error {}

/** What a key that may not see Logic is told (HO-20): Homey answers it 401 or 403 there. */
const NO_LOGIC = 'The API key may not see Homey\'s variables: make a new key that may view Logic (and control it, to set them), in Homey\'s settings (API keys).';

/** What a key that may not see or start flows is told (HO-26). */
const NO_FLOWS = 'The API key may not start Homey\'s flows: make a new key that may view and start flows, in Homey\'s settings (API keys).';

export class HomeyDriver implements Driver {
    #host!: Host;
    #base = '';
    #socketUrl = '';
    #key = '';
    #homeyId: string | undefined;
    /** The id of the Homey this connection was made for, where it has one (HO-9). */
    #connectionHomeyId: string | undefined;
    #sourcesByDevice = new Map<string, DataSource[]>();
    #devices = new Map<string, Device>();
    /** Each source's picture (a `data:` URL) or video address, by `mediaKey` (HO-14). */
    #media = new Map<string, string>();
    /** The logic variables by id, once a source has named them (HO-17); undefined until then. */
    #variables: Map<string, Variable> | undefined;
    /** The flows that can be started, by id, as last read (HO-27). */
    #flows = new Map<string, Flow>();
    #lastRefresh = Number.NEGATIVE_INFINITY;
    #running = false;
    #socket: HostWebSocket | undefined;
    #disposed = false;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const address = text(config.host);
        if (address === undefined) {
            throw new Error('homey: "host" is required (the Homey, such as 192.168.1.50)');
        }
        const key = text(config.key);
        if (key === undefined) {
            throw new Error('homey: "key" is required (an API key made in Homey\'s settings)');
        }

        this.#host = host;
        this.#base = `http://${address}`;
        this.#socketUrl = `ws://${address}/socket.io/?EIO=4&transport=websocket`;
        this.#key = key;
        this.#connectionHomeyId = text(config.homeyId)?.toLowerCase();
    }

    register(source: DataSource) : void {
        const id = deviceIdOf(source);
        if (id === undefined) {
            return;
        }
        const sources = this.#sourcesByDevice.get(id) ?? [];
        sources.push(source);
        this.#sourcesByDevice.set(id, sources);
    }

    async refresh(sources: readonly DataSource[]) : Promise<void> {
        const due = sources.filter((source) => flowIdOf(source) === undefined);

        for (const source of sources) {
            if (flowIdOf(source) !== undefined) {
                // A flow has nothing to read, which is not a failure (HO-27).
                this.#host.notify(source);
            }
        }

        if (due.length === 0) {
            return;
        }

        this.#lastRefresh = Date.now();
        this.#keepLive();

        const wantsVariables = due.some((source) => deviceIdOf(source) === VARIABLES);
        let variablesFailure: string | undefined;

        try {
            const [devices, variables] = await Promise.all([this.#fetchDevices(), wantsVariables ? this.#readVariables() : undefined]);

            this.#devices = devices;
            variablesFailure = variables?.failure;
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            for (const source of due) {
                this.#host.fail(source, reason);
            }

            return;
        }
        const failedMedia = await this.#readMedia(due);
        for (const id of this.#devices.keys()) {
            this.#notify(id);
        }

        if (wantsVariables) {
            this.#notify(VARIABLES);
        }

        for (const source of due) {
            const id = deviceIdOf(source);
            const device = id === undefined ? undefined : this.#devices.get(id);
            if (id === undefined) {
                this.#host.fail(source, 'the source names no "device"');
            } else if (id === VARIABLES) {
                const variableId = capabilityIdOf(source);

                if (variablesFailure !== undefined) {
                    this.#host.fail(source, variablesFailure);
                } else if (variableId !== undefined && !this.#variables?.has(variableId)) {
                    this.#host.fail(source, `the Homey has no variable ${variableId}`);
                }
            } else if (!device) {
                this.#host.fail(source, `the Homey has no device ${id}`);
            } else if (!device.available) {
                this.#host.fail(source, device.unavailableMessage ?? `${device.name} is not available`);
            } else {
                const capability = capabilityIdOf(source);
                const mediaFailure = capability === undefined ? undefined : failedMedia.get(mediaKey(device.id, capability));
                if (capability !== undefined && !hasValue(device, capability)) {
                    this.#host.fail(source, `${device.name} has no ${capability}`);
                } else if (mediaFailure !== undefined) {
                    this.#host.fail(source, mediaFailure);
                }
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        if (flowIdOf(source) !== undefined) {
            return [];
        }

        const id = deviceIdOf(source);

        if (id === VARIABLES) {
            const variableId = capabilityIdOf(source);

            if (!this.#variables) {
                return null;
            }

            if (variableId === undefined) {
                return [{ value: variablesRecord(this.#variables) }];
            }

            const variable = this.#variables.get(variableId);

            return variable ? [{ value: variable.value }] : null;
        }

        const device = id === undefined ? undefined : this.#devices.get(id);
        if (!device) {
            return null;
        }
        const capabilityId = capabilityIdOf(source);
        if (capabilityId === undefined) {
            return [{ value: deviceRecord(device) }];
        }
        if (capabilityId.startsWith(IMAGE) || capabilityId.startsWith(VIDEO)) {
            return [{ value: this.#media.get(mediaKey(device.id, capabilityId)) ?? null }];
        }
        const capability = device.capabilities.get(capabilityId);

        return capability ? [{ value: valueOf(capabilityId, capability) }] : null;
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const flowId = source ? flowIdOf(source) : undefined;

        if (flowId !== undefined) {
            return name === START_COMMAND ? this.#startFlow(flowId) : false;
        }

        const id = source ? deviceIdOf(source) : undefined;
        if (id === undefined) {
            throw new Error('the source names no "device"');
        }
        if (source && id === VARIABLES) {
            return this.#setVariable(name, arg, source);
        }
        const device = this.#devices.get(id) ?? (await this.#fetchDevice(id));
        const writes = writesOf(device, name, arg);
        if (!writes) {
            return false;
        }

        const put = (capability: string, value: unknown) : Promise<unknown> => this.#request('PUT', `/api/manager/devices/device/${encodeURIComponent(id)}/capability/${encodeURIComponent(capability)}`, { value });
        // In order, but hue and saturation at once: a light's app makes one color of the two and
        // refuses one alone (Homey's Hue app answered 500 to saturation sent after hue, 2026-10-28).
        const together = writes.filter(([capability]) => TOGETHER.has(capability));
        for (const [capability, value] of writes) {
            if (!TOGETHER.has(capability)) {
                await put(capability, value);
            } else if (capability === together[0]?.[0]) {
                await Promise.all(together.map(([each, eachValue]) => put(each, eachValue)));
            }
        }
        // What Homey will report: kept until its event or the next refresh confirms it.
        for (const [capability, value] of writes) {
            const known = device.capabilities.get(capability);
            if (known && known.getable !== false) {
                known.value = value;
            }
        }
        this.#devices.set(id, device);
        this.#notify(id);

        return true;
    }

    async listDevices() : Promise<DriverDevice[]> {
        const [devices, zones] = await Promise.all([this.#fetchDevices(), this.#zoneNames()]);

        return [...devices.values()].map((device) => {
            const place = device.zone ? zones.get(device.zone) : undefined;

            return { id: device.id, name: device.name, ...(device.class ? { kind: device.class } : {}), ...(place ? { place } : {}) };
        });
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'device') {
            const [devices, zones] = await Promise.all([this.#fetchDevices(), this.#zoneNames()]);

            return [...devices.values()].map((device) : Choice => {
                const detail = [device.class, device.zone ? zones.get(device.zone) : undefined, device.available ? undefined : 'not available'].filter((part) => part !== undefined).join(' · ');
                // What it is, and what its capabilities give, so that a light is offered devices that switch (T-10).
                const offers = [...new Set([
                    ...(device.videos.length > 0 ? ['video' as const] : []),
                    ...(device.images.length > 0 ? ['image' as const] : []),
                    ...[...device.capabilities].flatMap(([id, capability]) => {
                        const gives = capability.getable === false ? undefined : givesOf(id, capability);
                        return gives ? [gives.kind] : [];
                    }),
                ])];

                return { value: device.id, label: device.name, ...(detail !== '' ? { detail } : {}), offers: [roleOf(device) ?? 'record', ...offers] };
            });
        }
        if (parameter === FLOW_PARAMETER) {
            return this.#flowChoices();
        }
        if (parameter !== 'capability') {
            return [];
        }

        if (deviceIdOf(chosen) === VARIABLES) {
            return [...(await this.#fetchVariables()).values()].map((variable) => {
                const gives = variableGives(variable);

                return { value: variable.id, label: variable.name, detail: describeValue(variable.value, undefined), ...(gives ? { gives } : {}) };
            });
        }

        const device = await this.#fetchDevice(deviceIdOf(chosen));

        return [...mediaChoices(device), ...[...device.capabilities].filter(([, capability]) => capability.getable !== false).map(([id, capability]) => {
            const gives = givesOf(id, capability);
            const unit = id === 'dim' ? '%' : capability.units;

            return { value: id, label: capability.title ?? id, detail: describeValue(valueOf(id, capability), unit), ...(gives ? { gives } : {}) };
        })];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const flowId = flowIdOf(options);

        if (flowId !== undefined) {
            return { label: (await this.#flowOf(flowId)).name, commands: [{ name: START_COMMAND, label: 'Start the flow' }] };
        }

        if (deviceIdOf(options) === VARIABLES) {
            return this.#describeVariable(capabilityIdOf(options));
        }

        const device = await this.#fetchDevice(deviceIdOf(options));
        const capabilityId = capabilityIdOf(options);
        const capability = capabilityId === undefined ? undefined : device.capabilities.get(capabilityId);
        const gives: ValueInfo | undefined = capabilityId === undefined
            ? { kind: roleOf(device) ?? 'record' }
            : pictureOf(device, capabilityId) ? { kind: 'image' }
            : videoOf(device, capabilityId) ? { kind: 'video' }
            : capability ? givesOf(capabilityId, capability) : undefined;

        // A device by its name; one of its values with the value's, as the setup flow names its tiles.
        const label = capability ? `${device.name} ${capability.title ?? capabilityId}` : device.name;

        return { ...(gives ? { gives } : {}), label, commands: commandsOf(device) };
    }

    async test() : Promise<TestResult> {
        try {
            const system = await this.#get('/api/manager/system/');
            // The Homey's id, checked against the connection's, or learned for it (HO-9).
            const id = isRecord(system) ? text(system.cloudId)?.toLowerCase() : undefined;
            if (this.#connectionHomeyId !== undefined && id !== undefined && id !== this.#connectionHomeyId) {
                return { ok: false, reason: `This is not the Homey this connection was made for (${this.#connectionHomeyId}).` };
            }

            const devices = await this.#fetchDevices();
            const model = isRecord(system) ? text(system.homeyModelName) : undefined;
            const version = isRecord(system) ? text(system.homeyVersion) : undefined;
            const count = devices.size === 1 ? 'one device' : `${devices.size} devices`;
            const detail = `${model ?? 'Homey'}${version ? `, Homey ${version}` : ''}: ${count}.`;

            return this.#connectionHomeyId === undefined && id !== undefined ? { ok: true, detail, config: { homeyId: id } } : { ok: true, detail };
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error), ...(error instanceof KeyRefusedError ? { needsPairing: true as const } : {}) };
        }
    }

    async dispose() : Promise<void> {
        this.#disposed = true;
        await this.#socket?.close();
    }

    // ---- HTTP -------------------------------------------------------------------------------------

    async #request(method: string, path: string, body?: unknown) : Promise<unknown> {
        const response = await this.#host.fetch(`${this.#base}${path}`, {
            method,
            headers: { Authorization: `Bearer ${this.#key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            timeoutMs: REQUEST_TIMEOUT_MS,
        });
        if (response.status === 401 || response.status === 403) {
            throw new KeyRefusedError('The Homey refused the API key: make one in Homey\'s settings (API keys) and enter it again.');
        }
        if (!response.ok) {
            throw new Error(`${path} answered ${response.status}`);
        }
        const answer = await response.text();

        return answer === '' ? undefined : (JSON.parse(answer) as unknown);
    }

    #get(path: string) : Promise<unknown> {
        return this.#request('GET', path);
    }

    async #fetchDevices() : Promise<Map<string, Device>> {
        const listed = await this.#get('/api/manager/devices/device/');
        const devices = new Map<string, Device>();
        for (const raw of isRecord(listed) ? Object.values(listed) : []) {
            const device = deviceOf(raw);
            if (device) {
                devices.set(device.id, device);
            }
        }

        return devices;
    }

    async #fetchDevice(id: string | undefined) : Promise<Device> {
        if (id === undefined) {
            throw new Error('choose a device first');
        }
        const device = (await this.#fetchDevices()).get(id);
        if (!device) {
            throw new Error(`the Homey has no device ${id}`);
        }

        return device;
    }

    async #zoneNames() : Promise<Map<string, string>> {
        const names = new Map<string, string>();
        try {
            const zones = await this.#get('/api/manager/zones/zone/');
            for (const zone of isRecord(zones) ? Object.values(zones) : []) {
                if (isRecord(zone) && typeof zone.id === 'string' && typeof zone.name === 'string') {
                    names.set(zone.id, zone.name);
                }
            }
        } catch {
            // Without them the devices are listed all the same, only without their rooms.
        }

        return names;
    }

    /** The logic variables by id; a key that may not see Logic is told so (HO-20). */
    async #fetchVariables() : Promise<Map<string, Variable>> {
        let listed: unknown;

        try {
            listed = await this.#get('/api/manager/logic/variable/');
        } catch (error) {
            throw error instanceof KeyRefusedError ? new Error(NO_LOGIC) : error;
        }

        const variables = new Map<string, Variable>();

        for (const raw of isRecord(listed) ? Object.values(listed) : []) {
            const variable = variableOf(raw);

            if (variable) {
                variables.set(variable.id, variable);
            }
        }

        return variables;
    }

    /** The variables, kept for the sources that name them; what failed, for those sources. */
    async #readVariables() : Promise<{ failure: string | undefined }> {
        try {
            this.#variables = await this.#fetchVariables();

            return { failure: undefined };
        } catch (error) {
            return { failure: error instanceof Error ? error.message : String(error) };
        }
    }

    async #describeVariable(variableId: string | undefined) : Promise<SourceDescription> {
        const variables = await this.#fetchVariables();

        // All of them, as action tiles from before the form asked for one have it (HO-19): each variable set by its id.
        if (variableId === undefined) {
            const commands = [...variables.values()].flatMap((variable) : CommandInfo[] => {
                const set = variableCommandsOf(variable).find((command) => command.name === 'set');

                return set ? [{ name: variable.id, label: `Set ${variable.name}`, ...(set.argument ? { argument: set.argument } : {}) }] : [];
            });

            return { gives: { kind: 'record' }, label: 'Variables', commands };
        }

        const variable = variables.get(variableId);

        if (!variable) {
            throw new Error(`the Homey has no variable ${variableId}`);
        }

        const gives = variableGives(variable);

        return { ...(gives ? { gives } : {}), label: variable.name, commands: variableCommandsOf(variable) };
    }

    /**
     * A variable set (HO-19): `{ value }`; Homey answers `{ variable: { value } }` with 200 and changes
     * nothing (2026-12-09). A source that names a variable takes `set` (and `on`, `off`); all of them,
     * each variable's id as a command.
     */
    async #setVariable(name: string, arg: unknown, source: DataSource) : Promise<boolean> {
        const named = capabilityIdOf(source);
        const variableId = named ?? name;
        const variable = this.#variables?.get(variableId) ?? (await this.#fetchVariables()).get(variableId);

        if (!variable) {
            if (named === undefined) {
                return false;
            }

            throw new Error(`the Homey has no variable ${variableId}`);
        }

        const value = variableWriteOf(variable, named === undefined ? 'set' : name, arg);

        if (value === undefined) {
            return false;
        }

        await this.#request('PUT', `/api/manager/logic/variable/${encodeURIComponent(variable.id)}`, { value });
        // What Homey will report: kept until its event or the next refresh confirms it.
        variable.value = value;
        this.#variables?.set(variable.id, variable);
        this.#notify(VARIABLES);

        return true;
    }

    /** The flows that can be started, by id, both kinds; a key that may not see them is told so (HO-26). */
    async #fetchFlows() : Promise<Map<string, Flow>> {
        const listOf = async (kind: FlowKind) : Promise<Flow[]> => {
            const listed = await this.#get(`/api/manager/flow/${kind}`);

            return (isRecord(listed) ? Object.values(listed) : []).flatMap((raw) => flowOf(raw, kind) ?? []);
        };

        try {
            const lists = await Promise.all([listOf('flow'), listOf('advancedflow')]);

            this.#flows = new Map(lists.flat().map((flow) => [flow.id, flow]));
        } catch (error) {
            throw error instanceof KeyRefusedError ? new Error(NO_FLOWS) : error;
        }

        return this.#flows;
    }

    /** The flows to choose from (HO-22), by name, each with its folder and whether it is an advanced one. */
    async #flowChoices() : Promise<Choice[]> {
        const [flows, folders] = await Promise.all([this.#fetchFlows(), this.#flowFolders()]);

        return [...flows.values()]
            .map((flow) : Choice => {
                const folder = flow.folder === undefined ? undefined : folders.get(flow.folder);
                const detail = [folder, flow.kind === 'advancedflow' ? 'advanced flow' : undefined].filter((part) => part !== undefined).join(' · ');

                return { value: flow.id, label: flow.name, ...(detail !== '' ? { detail } : {}) };
            })
            .sort((one, other) => one.label.localeCompare(other.label));
    }

    async #flowFolders() : Promise<Map<string, string>> {
        const names = new Map<string, string>();

        try {
            const listed = await this.#get('/api/manager/flow/flowfolder');

            for (const folder of isRecord(listed) ? Object.values(listed) : []) {
                if (isRecord(folder) && typeof folder.id === 'string' && typeof folder.name === 'string') {
                    names.set(folder.id, folder.name);
                }
            }
        } catch {
            // Without them the flows are listed all the same, only without their folders.
        }

        return names;
    }

    async #flowOf(id: string) : Promise<Flow> {
        const flow = this.#flows.get(id) ?? (await this.#fetchFlows()).get(id);

        if (!flow) {
            throw new Error('the Homey no longer has this flow, or it can\'t be started');
        }

        return flow;
    }

    /** A flow started, once (HO-24): without an answer it is not asked again, as it may have started. */
    async #startFlow(id: string) : Promise<boolean> {
        const flow = await this.#flowOf(id);

        try {
            await this.#request('POST', `/api/manager/flow/${flow.kind}/${encodeURIComponent(flow.id)}/trigger`, {});
        } catch (error) {
            // Read again at the next tap: it may be gone, disabled or changed.
            this.#flows.delete(id);

            if (error instanceof KeyRefusedError) {
                throw new Error(NO_FLOWS, { cause: error });
            }

            throw new Error(`${flow.name} was not confirmed as started: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }

        return true;
    }

    /**
     * The pictures and video addresses the due sources name (HO-14), each fetched once; what cannot
     * be had is returned with the reason, by `mediaKey`. Not for a device that is not available.
     */
    async #readMedia(due: readonly DataSource[]) : Promise<Map<string, string>> {
        const wanted = new Map<string, { device: Device; capability: string }>();
        for (const source of due) {
            const device = this.#devices.get(deviceIdOf(source) ?? '');
            const capability = capabilityIdOf(source);
            if (device?.available && capability !== undefined && (pictureOf(device, capability) || videoOf(device, capability))) {
                wanted.set(mediaKey(device.id, capability), { device, capability });
            }
        }
        const failed = new Map<string, string>();
        await Promise.all([...wanted].map(async ([key, { device, capability }]) => {
            const picture = pictureOf(device, capability);
            const video = videoOf(device, capability);
            try {
                if (picture) {
                    this.#media.set(key, await this.#picture(picture.url));
                } else if (video) {
                    this.#media.set(key, await this.#videoAddress(video.videoId));
                }
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                if (video) {
                    this.#media.delete(key);
                }
                failed.set(key, `${device.name}: ${picture ? 'no picture' : 'no live video'} (${reason})`);
            }
        }));

        return failed;
    }

    /** A picture now, as a `data:` URL: the shells are secure origins, which do not load an `http://` picture (HA-7). */
    async #picture(url: string) : Promise<string> {
        const response = await this.#host.fetch(/^https?:\/\//i.test(url) ? url : `${this.#base}${url}`, { headers: { Authorization: `Bearer ${this.#key}` }, timeoutMs: PICTURE_TIMEOUT_MS });
        if (!response.ok) {
            throw new Error(`answered ${response.status}`);
        }
        const type = response.headers['content-type']?.split(';')[0]?.trim();

        return `data:${type?.startsWith('image/') ? type : 'image/jpeg'};base64,${bytesToBase64(await response.bytes())}`;
    }

    /** A live video's address now, from Homey's videos manager: RTSP for UniFi Protect's cameras. */
    async #videoAddress(videoId: string) : Promise<string> {
        const answer = await this.#get(`/api/manager/videos/video/${encodeURIComponent(videoId)}/video-url`);
        const url = isRecord(answer) ? text(answer.url) : undefined;
        if (url === undefined) {
            throw new Error('Homey gave no address');
        }

        return url.startsWith('/') ? `${this.#base}${url}` : url;
    }

    #notify(id: string) : void {
        for (const source of this.#sourcesByDevice.get(id) ?? []) {
            this.#host.notify(source);
        }
    }

    // ---- The realtime socket (HO-5) -----------------------------------------------------------------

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
                this.#host.log(`realtime socket: ${error instanceof Error ? error.message : String(error)}; again in ${retryMs / 1000} s`);
            }
            if (!this.#isLive()) {
                break;
            }
            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }
    }

    /** One connection: open, hand-shake, subscribe, apply events, close when idle. Resolves when it closed. */
    async #listen() : Promise<void> {
        if (this.#homeyId === undefined) {
            const system = await this.#get('/api/manager/system/');
            this.#homeyId = isRecord(system) ? text(system.cloudId) : undefined;
        }
        const socket = await this.#host.ws(this.#socketUrl);
        this.#socket = socket;
        let closed = false;
        const closing = new Promise<void>((resolve) => {
            socket.onClose(() => {
                closed = true;
                resolve();
            });
        });
        const session = new SocketSession(socket, this.#key, this.#homeyId, (uri, event, data) => this.#apply(uri, event, data), () => [...this.#devices.keys()]);
        socket.onMessage((message) => {
            if (typeof message === 'string') {
                session.receive(message);
            }
        });

        while (!closed) {
            if (!this.#isLive()) {
                await socket.close();
                break;
            }
            await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
        }
        await closing;
        this.#socket = undefined;
    }

    /** One event: a capability's new value, a device created, changed or deleted, or a variable's (HO-18). */
    #apply(uri: string, event: string, data: unknown) : void {
        if (uri === 'homey:manager:logic') {
            this.#applyVariable(event, data);
            return;
        }
        if (uri.startsWith('homey:device:') && event === 'capability' && isRecord(data) && typeof data.capabilityId === 'string') {
            const id = uri.slice('homey:device:'.length);
            const capability = this.#devices.get(id)?.capabilities.get(data.capabilityId);
            if (capability) {
                capability.value = data.value ?? null;
                this.#notify(id);
            }
            return;
        }
        if (uri !== 'homey:manager:devices') {
            return;
        }
        if (event === 'device.delete' && isRecord(data) && typeof data.id === 'string') {
            this.#devices.delete(data.id);
            this.#notify(data.id);
            return;
        }
        const device = (event === 'device.create' || event === 'device.update') ? deviceOf(data) : undefined;
        if (device) {
            this.#devices.set(device.id, device);
            this.#notify(device.id);
        }
    }

    /** `variable.create`, `variable.update` (the whole variable, as read on 2026-12-09) and `variable.delete`. */
    #applyVariable(event: string, data: unknown) : void {
        // Not read yet: nothing names them, and a part of them would read as all of them.
        if (!this.#variables) {
            return;
        }

        const variable = variableOf(data);

        if (!variable) {
            return;
        }

        if (event === 'variable.delete') {
            this.#variables.delete(variable.id);
        } else if (event === 'variable.create' || event === 'variable.update') {
            this.#variables.set(variable.id, variable);
        } else {
            return;
        }

        this.#notify(VARIABLES);
    }
}

/**
 * The socket.io conversation over Homey's WebSocket (Engine.IO 4 packets, socket.io 4 messages):
 * connect, `handshakeClient` with the key, connect to the namespace it gives (`/api`), subscribe to
 * the devices' manager and to each device, and hand each event on. Pings are answered.
 */
export class SocketSession {
    #socket: HostWebSocket;
    #key: string;
    #homeyId: string | undefined;
    #onEvent: (uri: string, event: string, data: unknown) => void;
    #deviceIds: () => string[];
    #namespace: string | undefined;
    #nextAck = 0;
    #acks = new Map<number, (args: unknown[]) => void>();

    constructor(socket: HostWebSocket, key: string, homeyId: string | undefined, onEvent: (uri: string, event: string, data: unknown) => void, deviceIds: () => string[]) {
        this.#socket = socket;
        this.#key = key;
        this.#homeyId = homeyId;
        this.#onEvent = onEvent;
        this.#deviceIds = deviceIds;
    }

    receive(packet: string) : void {
        // Engine.IO: open, ping; socket.io messages are 4 followed by their type.
        if (packet.startsWith('0')) {
            this.#send('40');
            return;
        }
        if (packet === '2') {
            this.#send('3');
            return;
        }
        if (!packet.startsWith('4')) {
            return;
        }

        const message = /^4(\d)(\/[^,]*,)?(\d*)(.*)$/s.exec(packet);
        if (!message) {
            return;
        }
        const [, type, nsp, ack, json] = message;
        const namespace = nsp?.slice(0, -1);
        switch (type) {
            case '0':
                // Connected: the main namespace hand-shakes, the Homey's namespace subscribes.
                if (namespace === undefined) {
                    this.#emit(undefined, ['handshakeClient', { token: this.#key, ...(this.#homeyId ? { homeyId: this.#homeyId } : {}) }], (args) => {
                        const result = args[1];
                        const given = isRecord(result) ? text(result.namespace) : undefined;
                        if (given) {
                            this.#namespace = given;
                            this.#send(`40${given},`);
                        }
                    });
                } else if (namespace === this.#namespace) {
                    // The variables' manager last: a key that may not see Logic is refused that one only.
                    for (const uri of ['homey:manager:devices', ...this.#deviceIds().map((id) => `homey:device:${id}`), 'homey:manager:logic']) {
                        this.#emit(namespace, ['subscribe', uri]);
                    }
                }
                break;
            case '2': {
                // An event: [uri, event, data].
                const args = parse(json);
                if (Array.isArray(args) && typeof args[0] === 'string' && typeof args[1] === 'string') {
                    if (args[0] === 'homey:manager:devices' && args[1] === 'device.create' && isRecord(args[2]) && typeof args[2].id === 'string' && this.#namespace) {
                        this.#emit(this.#namespace, ['subscribe', `homey:device:${args[2].id}`]);
                    }
                    this.#onEvent(args[0], args[1], args[2]);
                }
                break;
            }
            case '3': {
                const handler = this.#acks.get(Number(ack));
                this.#acks.delete(Number(ack));
                const args = parse(json);
                handler?.(Array.isArray(args) ? args : []);
                break;
            }
            case '4':
                // A namespace refused (a key Homey does not take).
                void this.#socket.close();
                break;
        }
    }

    #emit(namespace: string | undefined, args: unknown[], onAck?: (args: unknown[]) => void) : void {
        const id = ++this.#nextAck;
        if (onAck) {
            this.#acks.set(id, onAck);
        }
        this.#send(`42${namespace ? `${namespace},` : ''}${id}${JSON.stringify(args)}`);
    }

    #send(packet: string) : void {
        this.#socket.send(packet).catch(() => {
            // A socket that closes is reconnected by the driver's loop.
        });
    }
}

function parse(json: string | undefined) : unknown {
    try {
        return json ? (JSON.parse(json) as unknown) : undefined;
    } catch {
        return undefined;
    }
}

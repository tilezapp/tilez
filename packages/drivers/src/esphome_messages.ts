import { ProtobufMessage, ProtobufWriter } from '@tilez/util';

// The messages of ESPHome's native API that the driver uses (esphome-driver spec §1), from
// `api.proto` as aioesphomeapi 46.30.0 ships it (ESPHome 2026.10, API 1.19). Field numbers in
// protobuf only ever grow, so the same numbers read older devices (API 1.10 was read too).
//
// Entities and states are decoded per domain, as plain data with ESPHome's names for enums,
// lower-case (`heat_cool`, `fan_only`).

export const API_VERSION = { major: 1, minor: 19 } as const;

/** Message type numbers (`option (id)` in api.proto). */
export const MESSAGE = {
    helloRequest: 1,
    helloResponse: 2,
    authenticationRequest: 3,
    authenticationResponse: 4,
    disconnectRequest: 5,
    disconnectResponse: 6,
    pingRequest: 7,
    pingResponse: 8,
    deviceInfoRequest: 9,
    deviceInfoResponse: 10,
    listEntitiesRequest: 11,
    listEntitiesDone: 19,
    subscribeStatesRequest: 20,
    getTimeRequest: 36,
    getTimeResponse: 37,
    noiseEncryptionSetKeyRequest: 124,
    noiseEncryptionSetKeyResponse: 125,
} as const;

/**
 * The well-known key a device with encryption but no key of its own takes, so that a client can give
 * it one without sending it in the clear (§1.2; aioesphomeapi's `ZERO_NOISE_PSK`): 32 zero bytes.
 * It keeps out only those who listen, not those who stand in between.
 */
export const SETUP_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export type Domain = 'binary_sensor' | 'button' | 'climate' | 'cover' | 'fan' | 'light' | 'number' | 'select' | 'sensor' | 'switch' | 'text_sensor';

export type EntityCategory = 'none' | 'config' | 'diagnostic';

/** Where each domain's list and state messages keep what every entity has. */
interface DomainTable {
    readonly list: number;
    readonly state?: number;
    readonly icon: number;
    readonly category: number;
    readonly deviceClass?: number;
    readonly disabledByDefault: number;
    readonly deviceId: number;
}

const DOMAINS: Readonly<Record<Domain, DomainTable>> = {
    binary_sensor: { list: 12, state: 21, icon: 8, category: 9, deviceClass: 5, disabledByDefault: 7, deviceId: 10 },
    cover: { list: 13, state: 22, icon: 10, category: 11, deviceClass: 8, disabledByDefault: 9, deviceId: 13 },
    fan: { list: 14, state: 23, icon: 10, category: 11, disabledByDefault: 9, deviceId: 13 },
    light: { list: 15, state: 24, icon: 14, category: 15, disabledByDefault: 13, deviceId: 16 },
    sensor: { list: 16, state: 25, icon: 5, category: 13, deviceClass: 9, disabledByDefault: 12, deviceId: 14 },
    switch: { list: 17, state: 26, icon: 5, category: 8, deviceClass: 9, disabledByDefault: 7, deviceId: 10 },
    text_sensor: { list: 18, state: 27, icon: 5, category: 7, deviceClass: 8, disabledByDefault: 6, deviceId: 9 },
    climate: { list: 46, state: 47, icon: 19, category: 20, disabledByDefault: 18, deviceId: 26 },
    number: { list: 49, state: 50, icon: 5, category: 10, deviceClass: 13, disabledByDefault: 9, deviceId: 14 },
    select: { list: 52, state: 53, icon: 5, category: 8, disabledByDefault: 7, deviceId: 9 },
    button: { list: 61, icon: 5, category: 7, deviceClass: 8, disabledByDefault: 6, deviceId: 9 },
};

const DOMAIN_BY_LIST = new Map(Object.entries(DOMAINS).map(([domain, table]) => [table.list, domain as Domain]));
const DOMAIN_BY_STATE = new Map(Object.entries(DOMAINS).flatMap(([domain, table]) => (table.state === undefined ? [] : [[table.state, domain as Domain] as const])));

/** The domain whose entities a message lists, if it lists any. */
export const listedDomainOf = (type: number) : Domain | undefined => DOMAIN_BY_LIST.get(type);

/** The domain whose state a message carries, if it carries one. */
export const stateDomainOf = (type: number) : Domain | undefined => DOMAIN_BY_STATE.get(type);

// ---- Enums --------------------------------------------------------------------------------------

const CATEGORIES: readonly EntityCategory[] = ['none', 'config', 'diagnostic'];
export const CLIMATE_MODES = ['off', 'heat_cool', 'cool', 'heat', 'fan_only', 'dry', 'auto'] as const;
const CLIMATE_FAN_MODES = ['on', 'off', 'auto', 'low', 'medium', 'high', 'middle', 'focus', 'diffuse', 'quiet'] as const;
const CLIMATE_SWING_MODES = ['off', 'both', 'vertical', 'horizontal'] as const;
const CLIMATE_PRESETS = ['none', 'home', 'away', 'boost', 'comfort', 'eco', 'sleep', 'activity'] as const;
const CLIMATE_ACTIONS: Readonly<Record<number, string>> = { 0: 'off', 2: 'cooling', 3: 'heating', 4: 'idle', 5: 'drying', 6: 'fan', 7: 'defrosting' };
const COVER_OPERATIONS = ['idle', 'opening', 'closing'] as const;
const SENSOR_STATE_CLASSES = ['none', 'measurement', 'total_increasing', 'total', 'measurement_angle'] as const;
const NUMBER_MODES = ['auto', 'box', 'slider'] as const;
const TEMPERATURE_UNITS = ['celsius', 'fahrenheit', 'kelvin'] as const;

export type ClimateMode = typeof CLIMATE_MODES[number];

/** Light color modes: bit flags of what a mode controls (api.proto `ColorMode`). */
export const COLOR_MODE = {
    onOff: 1,
    brightness: 2,
    white: 4,
    colorTemperature: 8,
    coldWarmWhite: 16,
    rgb: 32,
} as const;

/** An enum's name, or its number as text for one this version does not know. */
const nameOf = <Name extends string>(names: readonly Name[], value: number) : Name | `${number}` => names[value] ?? `${value}`;

// ---- Entities -----------------------------------------------------------------------------------

interface EntityCommon {
    readonly key: number;
    readonly objectId: string;
    readonly name: string;
    readonly icon: string;
    readonly deviceClass: string;
    readonly category: EntityCategory;
    readonly disabledByDefault: boolean;
    /** A sub-device of the node; 0 for the node itself. */
    readonly deviceId: number;
}

export type Entity = EntityCommon & (
    | { readonly domain: 'sensor'; readonly unit: string; readonly accuracyDecimals: number; readonly stateClass: string }
    | { readonly domain: 'binary_sensor'; readonly isStatus: boolean }
    | { readonly domain: 'text_sensor' }
    | { readonly domain: 'switch'; readonly assumedState: boolean }
    | { readonly domain: 'button' }
    | { readonly domain: 'fan'; readonly supportsOscillation: boolean; readonly supportsSpeed: boolean; readonly supportsDirection: boolean; readonly speedCount: number; readonly presetModes: readonly string[] }
    | { readonly domain: 'light'; readonly colorModes: readonly number[]; readonly minMireds: number; readonly maxMireds: number; readonly effects: readonly string[] }
    | { readonly domain: 'cover'; readonly supportsPosition: boolean; readonly supportsTilt: boolean; readonly supportsStop: boolean; readonly assumedState: boolean }
    | {
        readonly domain: 'climate';
        readonly supportsCurrentTemperature: boolean;
        readonly supportsTwoPointTarget: boolean;
        readonly supportsAction: boolean;
        readonly supportsCurrentHumidity: boolean;
        readonly supportsTargetHumidity: boolean;
        readonly modes: readonly string[];
        readonly fanModes: readonly string[];
        readonly customFanModes: readonly string[];
        readonly swingModes: readonly string[];
        readonly presets: readonly string[];
        readonly customPresets: readonly string[];
        readonly minTemperature: number;
        readonly maxTemperature: number;
        readonly targetStep: number;
        /** Older devices do not say: Celsius. */
        readonly temperatureUnit: string;
    }
    | { readonly domain: 'number'; readonly min: number; readonly max: number; readonly step: number; readonly unit: string; readonly mode: string }
    | { readonly domain: 'select'; readonly options: readonly string[] }
);

/** An entity from its list message; undefined for a message that lists none. */
export function decodeEntity(type: number, payload: Uint8Array) : Entity | undefined {
    const domain = listedDomainOf(type);
    if (!domain) {
        return undefined;
    }

    const table = DOMAINS[domain];
    const message = new ProtobufMessage(payload);
    const common: EntityCommon = {
        objectId: message.string(1),
        key: message.fixed32(2),
        name: message.string(3),
        icon: message.string(table.icon),
        deviceClass: table.deviceClass === undefined ? '' : message.string(table.deviceClass),
        category: CATEGORIES[message.uint32(table.category)] ?? 'none',
        disabledByDefault: message.bool(table.disabledByDefault),
        deviceId: message.uint32(table.deviceId),
    };

    switch (domain) {
        case 'sensor':
            return { ...common, domain, unit: message.string(6), accuracyDecimals: message.int32(7), stateClass: nameOf(SENSOR_STATE_CLASSES, message.uint32(10)) };

        case 'binary_sensor':
            return { ...common, domain, isStatus: message.bool(6) };

        case 'text_sensor':
        case 'button':
            return { ...common, domain };

        case 'switch':
            return { ...common, domain, assumedState: message.bool(6) };

        case 'fan':
            return {
                ...common,
                domain,
                supportsOscillation: message.bool(5),
                supportsSpeed: message.bool(6),
                supportsDirection: message.bool(7),
                speedCount: message.int32(8),
                presetModes: message.strings(12),
            };

        case 'light':
            return { ...common, domain, colorModes: lightColorModes(message), minMireds: message.float(9), maxMireds: message.float(10), effects: message.strings(11) };

        case 'cover':
            return { ...common, domain, supportsPosition: message.bool(6), supportsTilt: message.bool(7), supportsStop: message.bool(12), assumedState: message.bool(5) };

        case 'climate':
            return {
                ...common,
                domain,
                supportsCurrentTemperature: message.bool(5),
                supportsTwoPointTarget: message.bool(6),
                supportsAction: message.bool(12),
                supportsCurrentHumidity: message.bool(22),
                supportsTargetHumidity: message.bool(23),
                modes: message.uint32s(7).map((value) => nameOf(CLIMATE_MODES, value)),
                fanModes: message.uint32s(13).map((value) => nameOf(CLIMATE_FAN_MODES, value)),
                customFanModes: message.strings(15),
                swingModes: message.uint32s(14).map((value) => nameOf(CLIMATE_SWING_MODES, value)),
                presets: message.uint32s(16).map((value) => nameOf(CLIMATE_PRESETS, value)),
                customPresets: message.strings(17),
                minTemperature: message.float(8),
                maxTemperature: message.float(9),
                targetStep: message.float(10),
                temperatureUnit: nameOf(TEMPERATURE_UNITS, message.uint32(28)),
            };

        case 'number':
            return { ...common, domain, min: message.float(6), max: message.float(7), step: message.float(8), unit: message.string(11), mode: nameOf(NUMBER_MODES, message.uint32(12)) };

        case 'select':
            return { ...common, domain, options: message.strings(6) };
    }
}

/** A light's color modes; from the legacy flags for a device too old to list them. */
function lightColorModes(message: ProtobufMessage) : number[] {
    const modes = message.uint32s(12);
    if (modes.length > 0) {
        return modes;
    }

    let mode: number = COLOR_MODE.onOff;
    if (message.bool(5)) {
        mode |= COLOR_MODE.brightness;
    }
    if (message.bool(6)) {
        mode |= COLOR_MODE.rgb;
    }
    if (message.bool(8)) {
        mode |= COLOR_MODE.colorTemperature;
    }

    return [mode];
}

// ---- States -------------------------------------------------------------------------------------

export interface LightState {
    readonly on: boolean;
    readonly brightness: number;
    readonly colorMode: number;
    readonly colorBrightness: number;
    readonly red: number;
    readonly green: number;
    readonly blue: number;
    readonly white: number;
    /** In mireds. */
    readonly colorTemperature: number;
    readonly effect: string;
}

export interface ClimateState {
    readonly mode: string;
    readonly currentTemperature: number;
    readonly targetTemperature: number;
    readonly targetTemperatureLow: number;
    readonly targetTemperatureHigh: number;
    readonly action: string;
    readonly fanMode: string;
    readonly customFanMode: string;
    readonly swingMode: string;
    readonly preset: string;
    readonly customPreset: string;
    readonly currentHumidity: number;
    readonly targetHumidity: number;
}

export interface FanState {
    readonly on: boolean;
    readonly oscillating: boolean;
    readonly speedLevel: number;
    readonly direction: 'forward' | 'reverse';
    readonly presetMode: string;
}

export interface CoverState {
    /** 0 closed to 1 open. */
    readonly position: number;
    readonly tilt: number;
    readonly operation: string;
}

export type EntityState = { readonly key: number; readonly deviceId: number; readonly missing: boolean } & (
    | { readonly domain: 'sensor' | 'number'; readonly value: number }
    | { readonly domain: 'binary_sensor' | 'switch'; readonly value: boolean }
    | { readonly domain: 'text_sensor' | 'select'; readonly value: string }
    | { readonly domain: 'light'; readonly value: LightState }
    | { readonly domain: 'climate'; readonly value: ClimateState }
    | { readonly domain: 'fan'; readonly value: FanState }
    | { readonly domain: 'cover'; readonly value: CoverState }
);

/** An entity's state from its state message; undefined for a message that carries none. */
export function decodeState(type: number, payload: Uint8Array) : EntityState | undefined {
    const domain = stateDomainOf(type);
    if (!domain) {
        return undefined;
    }

    const message = new ProtobufMessage(payload);
    const key = message.fixed32(1);

    switch (domain) {
        case 'sensor':
        case 'number':
            return { key, deviceId: message.uint32(4), domain, missing: message.bool(3), value: message.float(2) };

        case 'binary_sensor':
            return { key, deviceId: message.uint32(4), domain, missing: message.bool(3), value: message.bool(2) };

        case 'switch':
            return { key, deviceId: message.uint32(3), domain, missing: message.bool(4), value: message.bool(2) };

        case 'text_sensor':
        case 'select':
            return { key, deviceId: message.uint32(4), domain, missing: message.bool(3), value: message.string(2) };

        case 'light':
            return {
                key,
                deviceId: message.uint32(14),
                domain,
                missing: false,
                value: {
                    on: message.bool(2),
                    brightness: message.float(3),
                    colorMode: message.uint32(11),
                    colorBrightness: message.float(10),
                    red: message.float(4),
                    green: message.float(5),
                    blue: message.float(6),
                    white: message.float(7),
                    colorTemperature: message.float(8),
                    effect: message.string(9),
                },
            };

        case 'climate':
            return {
                key,
                deviceId: message.uint32(16),
                domain,
                missing: message.bool(17),
                value: {
                    mode: nameOf(CLIMATE_MODES, message.uint32(2)),
                    currentTemperature: message.float(3),
                    targetTemperature: message.float(4),
                    targetTemperatureLow: message.float(5),
                    targetTemperatureHigh: message.float(6),
                    action: CLIMATE_ACTIONS[message.uint32(8)] ?? `${message.uint32(8)}`,
                    fanMode: nameOf(CLIMATE_FAN_MODES, message.uint32(9)),
                    customFanMode: message.string(11),
                    swingMode: nameOf(CLIMATE_SWING_MODES, message.uint32(10)),
                    preset: nameOf(CLIMATE_PRESETS, message.uint32(12)),
                    customPreset: message.string(13),
                    currentHumidity: message.float(14),
                    targetHumidity: message.float(15),
                },
            };

        case 'fan':
            return {
                key,
                deviceId: message.uint32(8),
                domain,
                missing: false,
                value: { on: message.bool(2), oscillating: message.bool(3), speedLevel: message.int32(6), direction: message.uint32(5) === 1 ? 'reverse' : 'forward', presetMode: message.string(7) },
            };

        case 'cover':
            return {
                key,
                deviceId: message.uint32(6),
                domain,
                missing: false,
                value: { position: message.float(3), tilt: message.float(4), operation: nameOf(COVER_OPERATIONS, message.uint32(5)) },
            };

        default:
            return undefined;
    }
}

// ---- The conversation ---------------------------------------------------------------------------

export function encodeHelloRequest(clientInfo: string) : Uint8Array {
    return new ProtobufWriter().string(1, clientInfo).uint(2, API_VERSION.major).uint(3, API_VERSION.minor).finish();
}

export interface HelloResponse {
    readonly apiVersion: { readonly major: number; readonly minor: number };
    readonly serverInfo: string;
    readonly name: string;
}

export function decodeHelloResponse(payload: Uint8Array) : HelloResponse {
    const message = new ProtobufMessage(payload);

    return { apiVersion: { major: message.uint32(1), minor: message.uint32(2) }, serverInfo: message.string(3), name: message.string(4) };
}

export interface DeviceInfo {
    readonly name: string;
    readonly friendlyName: string;
    readonly macAddress: string;
    readonly esphomeVersion: string;
    readonly compilationTime: string;
    readonly model: string;
    readonly manufacturer: string;
    readonly projectName: string;
    readonly projectVersion: string;
    readonly suggestedArea: string;
    readonly usesPassword: boolean;
    readonly apiEncryptionSupported: boolean;
    /** Encryption supported, no key set yet: a client may set one. */
    readonly apiEncryptionProvisionable: boolean;
}

export function decodeDeviceInfo(payload: Uint8Array) : DeviceInfo {
    const message = new ProtobufMessage(payload);

    return {
        usesPassword: message.bool(1),
        name: message.string(2),
        macAddress: message.string(3),
        esphomeVersion: message.string(4),
        compilationTime: message.string(5),
        model: message.string(6),
        projectName: message.string(8),
        projectVersion: message.string(9),
        manufacturer: message.string(12),
        friendlyName: message.string(13),
        suggestedArea: message.string(16),
        apiEncryptionSupported: message.bool(19),
        apiEncryptionProvisionable: message.bool(26),
    };
}

/** The time, for a device that asks for it (`time: platform: homeassistant` in its YAML). */
export function encodeTimeResponse(epochSeconds: number) : Uint8Array {
    return new ProtobufWriter().fixed32(1, epochSeconds).finish();
}

/** A device's new key (QE-6), sent over a connection encrypted with `SETUP_KEY`. */
export function encodeSetKeyRequest(key: Uint8Array) : Uint8Array {
    return new ProtobufWriter().bytes(1, key).finish();
}

/** Whether the device took the key. */
export const decodeSetKeyResponse = (payload: Uint8Array) : boolean => new ProtobufMessage(payload).bool(1);

/** Why a device closes the connection (`DisconnectRequest.reason`). */
export function decodeDisconnectReason(payload: Uint8Array) : 'unspecified' | 'provisioning_closed' {
    return new ProtobufMessage(payload).uint32(1) === 1 ? 'provisioning_closed' : 'unspecified';
}

// ---- Commands (EH-4) ----------------------------------------------------------------------------
// Each optional part goes with its `has_` flag. A zero the writer leaves out is read as zero, so
// `state: false` and mode `off` arrive all the same.

/** Command message types, by domain. */
export const COMMAND: Readonly<Record<Exclude<Domain, 'binary_sensor' | 'sensor' | 'text_sensor'>, number>> = {
    cover: 30,
    fan: 31,
    light: 32,
    switch: 33,
    climate: 48,
    number: 51,
    select: 54,
    button: 62,
};

export function encodeSwitchCommand(key: number, on: boolean, deviceId = 0) : Uint8Array {
    return new ProtobufWriter().fixed32(1, key).bool(2, on).uint(3, deviceId).finish();
}

export function encodeFanCommand(key: number, on: boolean, deviceId = 0) : Uint8Array {
    return new ProtobufWriter().fixed32(1, key).bool(2, true).bool(3, on).uint(14, deviceId).finish();
}

export interface LightCommand {
    readonly on?: boolean;
    /** 0 to 1. */
    readonly brightness?: number;
    /** One of the light's color modes (`ColorMode`). */
    readonly colorMode?: number;
    /** Each 0 to 1. */
    readonly rgb?: readonly [number, number, number];
    /** In mireds. */
    readonly colorTemperature?: number;
}

export function encodeLightCommand(key: number, command: LightCommand, deviceId = 0) : Uint8Array {
    const writer = new ProtobufWriter().fixed32(1, key);

    if (command.on !== undefined) {
        writer.bool(2, true).bool(3, command.on);
    }
    if (command.brightness !== undefined) {
        writer.bool(4, true).float(5, command.brightness);
    }
    if (command.colorMode !== undefined) {
        writer.bool(22, true).uint(23, command.colorMode);
    }
    if (command.rgb) {
        writer.bool(6, true).float(7, command.rgb[0]).float(8, command.rgb[1]).float(9, command.rgb[2]);
    }
    if (command.colorTemperature !== undefined) {
        writer.bool(12, true).float(13, command.colorTemperature);
    }

    return writer.uint(28, deviceId).finish();
}

export interface ClimateCommand {
    readonly mode?: string;
    readonly targetTemperature?: number;
    readonly targetTemperatureLow?: number;
    readonly targetTemperatureHigh?: number;
    /** One of ESPHome's fan modes (`auto`), or a custom one (`silent`). */
    readonly fanMode?: string;
    readonly swingMode?: string;
    /** One of ESPHome's presets (`eco`), or a custom one (`freeze protection`). */
    readonly preset?: string;
}

export function encodeClimateCommand(key: number, command: ClimateCommand, deviceId = 0) : Uint8Array {
    const writer = new ProtobufWriter().fixed32(1, key);
    const indexOf = (names: readonly string[], name: string) : number => names.indexOf(name);

    if (command.mode !== undefined) {
        const mode = indexOf(CLIMATE_MODES, command.mode);
        if (mode < 0) {
            throw new Error(`not a climate mode: ${command.mode}`);
        }
        writer.bool(2, true).uint(3, mode);
    }
    if (command.targetTemperature !== undefined) {
        writer.bool(4, true).float(5, command.targetTemperature);
    }
    if (command.targetTemperatureLow !== undefined) {
        writer.bool(6, true).float(7, command.targetTemperatureLow);
    }
    if (command.targetTemperatureHigh !== undefined) {
        writer.bool(8, true).float(9, command.targetTemperatureHigh);
    }
    if (command.fanMode !== undefined) {
        const fanMode = indexOf(CLIMATE_FAN_MODES, command.fanMode);
        if (fanMode >= 0) {
            writer.bool(12, true).uint(13, fanMode);
        } else {
            writer.bool(16, true).string(17, command.fanMode);
        }
    }
    if (command.swingMode !== undefined) {
        const swingMode = indexOf(CLIMATE_SWING_MODES, command.swingMode);
        if (swingMode < 0) {
            throw new Error(`not a swing mode: ${command.swingMode}`);
        }
        writer.bool(14, true).uint(15, swingMode);
    }
    if (command.preset !== undefined) {
        const preset = indexOf(CLIMATE_PRESETS, command.preset);
        if (preset >= 0) {
            writer.bool(18, true).uint(19, preset);
        } else {
            writer.bool(20, true).string(21, command.preset);
        }
    }

    return writer.uint(24, deviceId).finish();
}

/** A cover to a position (0 closed to 1 open), or stopped. */
export function encodeCoverCommand(key: number, command: { readonly position?: number; readonly stop?: boolean }, deviceId = 0) : Uint8Array {
    const writer = new ProtobufWriter().fixed32(1, key);

    if (command.position !== undefined) {
        writer.bool(4, true).float(5, command.position);
    }
    if (command.stop) {
        writer.bool(8, true);
    }

    return writer.uint(9, deviceId).finish();
}

export function encodeNumberCommand(key: number, value: number, deviceId = 0) : Uint8Array {
    return new ProtobufWriter().fixed32(1, key).float(2, value).uint(3, deviceId).finish();
}

export function encodeSelectCommand(key: number, option: string, deviceId = 0) : Uint8Array {
    return new ProtobufWriter().fixed32(1, key).string(2, option).uint(3, deviceId).finish();
}

export function encodeButtonCommand(key: number, deviceId = 0) : Uint8Array {
    return new ProtobufWriter().fixed32(1, key).uint(2, deviceId).finish();
}

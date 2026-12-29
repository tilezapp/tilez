import {
    describeValue,
    type Choice,
    type CommandArgument,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { EsphomeConnection, keyBytesOf, type ConnectionOptions } from './esphome_connection.ts';
import { FrameError, type Packet } from './esphome_frames.ts';
import { readMetricsPage, type MetricsPage } from './esphome_metrics.ts';
import {
    COLOR_MODE,
    COMMAND,
    SETUP_KEY,
    encodeButtonCommand,
    encodeClimateCommand,
    encodeCoverCommand,
    encodeFanCommand,
    encodeLightCommand,
    encodeNumberCommand,
    encodeSelectCommand,
    encodeSwitchCommand,
    type ClimateCommand,
    type DeviceInfo,
    type Domain,
    type Entity,
    type EntityState,
    type LightCommand,
} from './esphome_messages.ts';

// An ESPHome device through its native API (docs/specs/esphome-driver.md): one connection per
// device, over the host's TCP, encrypted when the connection has a key.
//
// - A source names an entity by its domain and name, `sensor/Temperature` (EH-2).
// - While something uses the device, one connection stays open, subscribed to every state, and
//   each change is applied at once (EH-5). There is no polling: a refresh only reports what the
//   connection holds. The connection closes after `IDLE_MS` without use, and is opened again with
//   back-off when it is lost.
// - Entities of sub-devices are not offered yet: not seen on a real device.
// - A connection `"via": "metrics"` reads the device's `/metrics` page instead (EH-11): no connection
//   stays open, the page is read every `METRICS_EVERY_MS`, and nothing can be switched or set.

/** Nothing used the device for this long: its connection is closed (EH-5). */
export const IDLE_MS = 120_000;
const WATCH_MS = 5_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** How long the first states may take to come, after subscribing. */
const FIRST_STATES_MS = 3_000;
/** How long a first use waits for the device. */
const READY_TIMEOUT_MS = 15_000;
/** How often `/metrics` is read (QE-8, the owner): the device builds the whole page for each request. */
export const METRICS_EVERY_MS = 15_000;
const METRICS_PORT = 80;
const METRICS_TIMEOUT_MS = 10_000;

const DOMAIN_LABELS: Readonly<Record<Domain, string>> = {
    sensor: 'Sensor',
    binary_sensor: 'Binary sensor',
    text_sensor: 'Text sensor',
    switch: 'Switch',
    button: 'Button',
    fan: 'Fan',
    light: 'Light',
    cover: 'Cover',
    climate: 'Climate',
    number: 'Number',
    select: 'Select',
};

const text = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** A float as the device meant it: a float32's last digits are noise. */
const tidy = (value: number) : number => Number(value.toPrecision(7));

/** A MAC as 12 lower-case hex digits, as mDNS gives it. */
const macOf = (value: string) : string => value.replace(/[^0-9a-f]/gi, '').toLowerCase();

/** What a source names an entity by (EH-2). */
export const entityIdOf = (entity: Entity) : string => `${entity.domain}/${entity.name}`;

const entityOptionOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.entity);

/**
 * A *config* button (a restart, a factory reset) is pressed only after a confirmation (EH-10), which
 * a tile's tap cannot ask for yet: until it can, it is neither offered nor pressed.
 */
const isGuarded = (entity: Entity) : boolean => entity.domain === 'button' && entity.category === 'config';

const GUARDED = (entity: Entity) : string => `${entity.name} is a setup button, pressed only after a confirmation, which Tilez cannot ask for yet`;

/** The entities a source can name: the node's own, without the guarded buttons. */
const isOffered = (entity: Entity) : boolean => entity.deviceId === 0 && !isGuarded(entity);

const hasMode = (modes: readonly number[], flag: number) : boolean => modes.some((mode) => (mode & flag) !== 0);

const hexByte = (fraction: number) : string => Math.round(Math.min(1, Math.max(0, fraction)) * 255).toString(16).padStart(2, '0');

const finiteOrNull = (value: number) : number | null => (Number.isFinite(value) ? tidy(value) : null);

/** A light's record (light-tile.md LT-1), each value where the light has it. */
function lightRecordOf(entity: Extract<Entity, { domain: 'light' }>, state: Extract<EntityState, { domain: 'light' }>['value']) : Record<string, unknown> {
    const record: Record<string, unknown> = { switch: state.on ? 'on' : 'off' };

    if (hasMode(entity.colorModes, COLOR_MODE.brightness)) {
        record.level = Math.round(state.brightness * 100);
    }
    if (hasMode(entity.colorModes, COLOR_MODE.colorTemperature | COLOR_MODE.coldWarmWhite) && state.colorTemperature > 0) {
        record.colorTemperature = Math.round(1_000_000 / state.colorTemperature);
    }
    if (hasMode(entity.colorModes, COLOR_MODE.rgb)) {
        record.color = `#${hexByte(state.red)}${hexByte(state.green)}${hexByte(state.blue)}`;
    }
    if ((state.colorMode & COLOR_MODE.rgb) !== 0) {
        record.colorMode = 'RGB';
    } else if ((state.colorMode & (COLOR_MODE.colorTemperature | COLOR_MODE.coldWarmWhite)) !== 0) {
        record.colorMode = 'CT';
    }

    return record;
}

/** What the device is doing, in the thermostat role's words (DR-5); undefined where it does not say. */
const THERMOSTAT_STATES: Readonly<Record<string, string>> = { heating: 'heating', cooling: 'cooling', idle: 'idle', off: 'off', drying: 'cooling', fan: 'idle', defrosting: 'heating' };

/**
 * A climate entity as a thermostat (DR-5): `temperature`, `setpoint` (the one the mode uses, DR-7),
 * `mode`, `state`, `humidity` and `unit`; with an air conditioner's fan mode, swing and preset beside
 * them (QE-5), and what it is doing in ESPHome's words (`action`).
 */
function thermostatRecordOf(entity: Extract<Entity, { domain: 'climate' }>, state: Extract<EntityState, { domain: 'climate' }>['value']) : Record<string, unknown> {
    let setpoint = finiteOrNull(state.targetTemperature);
    if (entity.supportsTwoPointTarget) {
        setpoint = state.mode === 'heat' ? finiteOrNull(state.targetTemperatureLow) : state.mode === 'cool' ? finiteOrNull(state.targetTemperatureHigh) : setpoint;
    }

    const record: Record<string, unknown> = {
        temperature: entity.supportsCurrentTemperature ? finiteOrNull(state.currentTemperature) : null,
        setpoint,
        mode: state.mode,
        unit: entity.temperatureUnit === 'fahrenheit' ? '°F' : '°C',
    };

    if (entity.supportsAction) {
        record.state = THERMOSTAT_STATES[state.action] ?? 'idle';
        record.action = state.action;
    }
    if (entity.supportsCurrentHumidity && Number.isFinite(state.currentHumidity)) {
        record.humidity = tidy(state.currentHumidity);
    }
    if (entity.fanModes.length > 0 || entity.customFanModes.length > 0) {
        record.fanMode = state.customFanMode || state.fanMode;
    }
    if (entity.swingModes.length > 0) {
        record.swingMode = state.swingMode;
    }
    if (entity.presets.length > 0 || entity.customPresets.length > 0) {
        record.preset = state.customPreset || state.preset;
    }

    return record;
}

/** The value a source of `entity` reads (EH-3); undefined while the device has none. */
export function valueOf(entity: Entity, state: EntityState | undefined) : unknown {
    if (!state || state.missing || state.domain !== entity.domain) {
        return undefined;
    }

    switch (state.domain) {
        case 'sensor': {
            if (!Number.isFinite(state.value)) {
                return undefined;
            }
            const decimals = entity.domain === 'sensor' ? Math.min(Math.max(entity.accuracyDecimals, 0), 10) : 6;

            return Number(state.value.toFixed(decimals));
        }

        case 'number':
            return Number.isFinite(state.value) ? tidy(state.value) : undefined;

        case 'binary_sensor':
        case 'switch':
            return state.value ? 'on' : 'off';

        case 'text_sensor':
        case 'select':
            return state.value;

        case 'fan':
            return state.value.on ? 'on' : 'off';

        case 'light':
            return entity.domain === 'light' ? lightRecordOf(entity, state.value) : undefined;

        case 'climate':
            return entity.domain === 'climate' ? thermostatRecordOf(entity, state.value) : undefined;

        case 'cover': {
            const position = Math.round(state.value.position * 100);
            const moving = state.value.operation === 'opening' || state.value.operation === 'closing';

            return { position, state: moving ? state.value.operation : position > 0 ? 'open' : 'closed' };
        }
    }
}

/** The most decimals passed on for a tile's number format (driver-setup DS-9). */
const MAX_DECIMALS = 6;

/** What a source of `entity` gives (EH-3, EH-6): a sensor with the decimals the device shows it with. */
export function givesOf(entity: Entity) : ValueInfo | undefined {
    switch (entity.domain) {
        case 'sensor':
        case 'number': {
            const decimals = entity.domain === 'sensor' && entity.accuracyDecimals >= 0 && entity.accuracyDecimals <= MAX_DECIMALS ? entity.accuracyDecimals : undefined;

            return { kind: 'number', ...(entity.unit ? { unit: entity.unit } : {}), ...(decimals === undefined ? {} : { decimals }) };
        }

        case 'binary_sensor':
        case 'switch':
        case 'fan':
            return { kind: 'onOff' };

        case 'text_sensor':
        case 'select':
            return { kind: 'text' };

        case 'light':
            return { kind: 'light' };

        case 'climate':
            return { kind: 'thermostat' };

        case 'cover':
            return { kind: 'record' };

        case 'button':
            return undefined;
    }
}

/** An ESPHome name as words: `heat_cool` is "Heat cool", `fan_only` "Fan only". */
const labelOf = (name: string) : string => {
    const words = name.replace(/_/g, ' ');

    return words.charAt(0).toUpperCase() + words.slice(1);
};

const listOf = (names: readonly string[]) : CommandArgument => ({ kind: 'text', values: names.map((name) => ({ value: name, label: labelOf(name) })) });

const kelvinOf = (mireds: number) : number => Math.round(1_000_000 / mireds);

/** The color mode a command asks for: the light's mode that does `flag`, the plainest first. */
function colorModeFor(entity: Extract<Entity, { domain: 'light' }>, flag: number) : number | undefined {
    const modes = entity.colorModes.filter((mode) => (mode & flag) !== 0);

    return modes.sort((a, b) => a - b)[0];
}

/** The commands an entity takes (EH-4), as the editor offers them. */
export function commandsOf(entity: Entity) : CommandInfo[] {
    switch (entity.domain) {
        case 'switch':
        case 'fan':
            return [{ name: 'on' }, { name: 'off' }];

        case 'light': {
            const commands: CommandInfo[] = [{ name: 'on' }, { name: 'off' }];
            if (hasMode(entity.colorModes, COLOR_MODE.brightness)) {
                commands.push({ name: 'setLevel', argument: { kind: 'number', unit: '%', min: 0, max: 100 } });
            }
            if (hasMode(entity.colorModes, COLOR_MODE.colorTemperature | COLOR_MODE.coldWarmWhite) && entity.minMireds > 0 && entity.maxMireds > 0) {
                commands.push({ name: 'setColorTemperature', argument: { kind: 'number', unit: 'K', min: kelvinOf(entity.maxMireds), max: kelvinOf(entity.minMireds) } });
            }
            if (hasMode(entity.colorModes, COLOR_MODE.rgb)) {
                commands.push({ name: 'setColor', argument: { kind: 'text' } });
            }
            return commands;
        }

        case 'climate': {
            const unit = entity.temperatureUnit === 'fahrenheit' ? '°F' : '°C';
            const commands: CommandInfo[] = [{
                name: 'set_setpoint',
                label: 'Set the set point',
                argument: {
                    kind: 'number',
                    unit,
                    ...(entity.minTemperature ? { min: entity.minTemperature } : {}),
                    ...(entity.maxTemperature ? { max: entity.maxTemperature } : {}),
                    ...(entity.targetStep ? { step: entity.targetStep } : {}),
                },
            }];
            if (entity.modes.length > 0) {
                commands.push({ name: 'set_mode', label: 'Set the mode', argument: listOf(entity.modes) });
            }
            // An air conditioner's (QE-5, the owner: commands for now).
            const fanModes = [...entity.fanModes, ...entity.customFanModes];
            if (fanModes.length > 0) {
                commands.push({ name: 'set_fan_mode', label: 'Set the fan mode', argument: listOf(fanModes) });
            }
            if (entity.swingModes.length > 0) {
                commands.push({ name: 'set_swing_mode', label: 'Set the swing', argument: listOf(entity.swingModes) });
            }
            const presets = [...entity.presets, ...entity.customPresets];
            if (presets.length > 0) {
                commands.push({ name: 'set_preset', label: 'Set the preset', argument: listOf(presets) });
            }
            return commands;
        }

        case 'cover': {
            const commands: CommandInfo[] = [{ name: 'open' }, { name: 'close' }];
            if (entity.supportsStop) {
                commands.push({ name: 'stop' });
            }
            if (entity.supportsPosition) {
                commands.push({ name: 'setPosition', argument: { kind: 'number', unit: '%', min: 0, max: 100 } });
            }
            return commands;
        }

        case 'number':
            return [{
                name: 'set',
                argument: {
                    kind: 'number',
                    ...(entity.unit ? { unit: entity.unit } : {}),
                    min: entity.min,
                    max: entity.max,
                    ...(entity.step ? { step: entity.step } : {}),
                },
            }];

        case 'select':
            return [{ name: 'set', argument: { kind: 'text', values: entity.options.map((option) => ({ value: option })) } }];

        case 'button':
            return isGuarded(entity) ? [] : [{ name: 'press' }];

        default:
            return [];
    }
}

const numberArgument = (name: string, arg: unknown) : number => {
    const value = typeof arg === 'string' && arg.trim() !== '' ? Number(arg) : arg;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${name} takes a number`);
    }

    return value;
};

const clamp = (value: number, min: number, max: number) : number => Math.min(max, Math.max(min, value));

/** A choice of `names` as a command's argument; an Error naming them for anything else. */
function oneOf(name: string, arg: unknown, names: readonly string[]) : string {
    if (typeof arg !== 'string' || !names.includes(arg)) {
        throw new Error(`${name} takes one of ${names.join(', ')}`);
    }

    return arg;
}

/** `#rrggbb` as three fractions. */
function rgbOf(arg: unknown) : [number, number, number] {
    const match = typeof arg === 'string' ? /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(arg.trim()) : null;
    if (!match) {
        throw new Error('setColor takes a color as #rrggbb');
    }

    return [parseInt(match[1]!, 16) / 255, parseInt(match[2]!, 16) / 255, parseInt(match[3]!, 16) / 255];
}

/**
 * The message a command sends (EH-4); undefined for a command the entity does not take. The
 * device answers with its new state, not a reply: the tile follows the state.
 */
export function packetOf(entity: Entity, name: string, arg: unknown, state?: EntityState) : Packet | undefined {
    if (!commandsOf(entity).some((command) => command.name === name)) {
        return undefined;
    }

    const { key, deviceId } = entity;

    switch (entity.domain) {
        case 'switch':
            return { type: COMMAND.switch, payload: encodeSwitchCommand(key, name === 'on', deviceId) };

        case 'fan':
            return { type: COMMAND.fan, payload: encodeFanCommand(key, name === 'on', deviceId) };

        case 'light':
            return { type: COMMAND.light, payload: encodeLightCommand(key, lightCommandOf(entity, name, arg), deviceId) };

        case 'climate':
            return { type: COMMAND.climate, payload: encodeClimateCommand(key, climateCommandOf(entity, name, arg, state?.domain === 'climate' ? state.value.mode : undefined), deviceId) };

        case 'cover': {
            if (name === 'stop') {
                return { type: COMMAND.cover, payload: encodeCoverCommand(key, { stop: true }, deviceId) };
            }
            const position = name === 'open' ? 1 : name === 'close' ? 0 : clamp(numberArgument(name, arg), 0, 100) / 100;
            return { type: COMMAND.cover, payload: encodeCoverCommand(key, { position }, deviceId) };
        }

        case 'number':
            return { type: COMMAND.number, payload: encodeNumberCommand(key, clamp(numberArgument(name, arg), entity.min, entity.max), deviceId) };

        case 'select':
            return { type: COMMAND.select, payload: encodeSelectCommand(key, oneOf(name, arg, entity.options), deviceId) };

        case 'button':
            return { type: COMMAND.button, payload: encodeButtonCommand(key, deviceId) };

        default:
            return undefined;
    }
}

function lightCommandOf(entity: Extract<Entity, { domain: 'light' }>, name: string, arg: unknown) : LightCommand {
    switch (name) {
        case 'on':
        case 'off':
            return { on: name === 'on' };

        case 'setLevel': {
            const level = clamp(numberArgument(name, arg), 0, 100);
            return level <= 0 ? { on: false } : { on: true, brightness: level / 100 };
        }

        case 'setColorTemperature': {
            const mireds = clamp(1_000_000 / numberArgument(name, arg), entity.minMireds, entity.maxMireds);
            const colorMode = colorModeFor(entity, COLOR_MODE.colorTemperature) ?? colorModeFor(entity, COLOR_MODE.coldWarmWhite);
            return { on: true, colorTemperature: mireds, ...(colorMode === undefined ? {} : { colorMode }) };
        }

        case 'setColor': {
            const colorMode = colorModeFor(entity, COLOR_MODE.rgb);
            return { on: true, rgb: rgbOf(arg), ...(colorMode === undefined ? {} : { colorMode }) };
        }

        default:
            throw new Error(`a light takes no ${name}`);
    }
}

function climateCommandOf(entity: Extract<Entity, { domain: 'climate' }>, name: string, arg: unknown, mode: string | undefined) : ClimateCommand {
    switch (name) {
        case 'set_setpoint': {
            const setpoint = numberArgument(name, arg);
            const value = entity.minTemperature < entity.maxTemperature ? clamp(setpoint, entity.minTemperature, entity.maxTemperature) : setpoint;
            if (!entity.supportsTwoPointTarget) {
                return { targetTemperature: value };
            }
            // A two-point climate: the set point its mode uses (DR-7).
            if (mode === 'heat') {
                return { targetTemperatureLow: value };
            }
            if (mode === 'cool') {
                return { targetTemperatureHigh: value };
            }
            throw new Error(`${entity.name} has two set points in this mode: set it to heat or cool first`);
        }

        case 'set_mode':
            return { mode: oneOf(name, arg, entity.modes) };

        case 'set_fan_mode':
            return { fanMode: oneOf(name, arg, [...entity.fanModes, ...entity.customFanModes]) };

        case 'set_swing_mode':
            return { swingMode: oneOf(name, arg, entity.swingModes) };

        case 'set_preset':
            return { preset: oneOf(name, arg, [...entity.presets, ...entity.customPresets]) };

        default:
            throw new Error(`a climate takes no ${name}`);
    }
}

/** A value in a few words: a light's or a climate's record as what matters of it, not as JSON. */
function summaryOf(entity: Entity, value: unknown) : string {
    const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

    if (entity.domain === 'light' && record) {
        return [record.switch, typeof record.level === 'number' && record.switch === 'on' ? `${record.level} %` : undefined].filter(Boolean).join(', ');
    }
    if (entity.domain === 'climate' && record) {
        const unit = typeof record.unit === 'string' ? record.unit : '°C';
        const temperature = typeof record.temperature === 'number' ? `${record.temperature} ${unit}` : undefined;
        const setpoint = typeof record.setpoint === 'number' ? `set to ${record.setpoint} ${unit}` : undefined;

        return [labelOf(String(record.mode)).toLowerCase(), temperature, setpoint].filter(Boolean).join(', ');
    }
    if (entity.domain === 'cover' && record) {
        return `${String(record.state)}, ${String(record.position)} %`;
    }

    const unit = entity.domain === 'sensor' || entity.domain === 'number' ? entity.unit : undefined;

    return describeValue(value, unit || undefined);
}

/** An entity's line in the editor: what it is, its value now, and its category (EH-6, EH-10). */
function detailOf(entity: Entity, value: unknown) : string {
    const parts = entity.domain === 'button' ? [DOMAIN_LABELS.button] : [DOMAIN_LABELS[entity.domain], summaryOf(entity, value)];

    if (entity.category !== 'none') {
        parts.push(entity.category);
    }

    return parts.join(' · ');
}

/** The device this connection was made for is not the one at its address. */
class OtherDeviceError extends Error {}

const HAS_KEY = 'The device has a key already: it can only be changed in its YAML (api: encryption: key:), or by someone who has it.';

/** Reading with a key just given: tried this often, so far apart. */
const KEY_ATTEMPTS = 3;
const KEY_RETRY_MS = 1_000;

const NO_METRICS = 'Read only needs prometheus: and web_server: in the device\'s YAML: add them and install it again, or connect live.';

const READ_ONLY = 'This connection is read only: it can\'t switch or set anything. Connect live for that.';

/** The address in a URL: an IPv6 address in brackets. */
const urlHostOf = (address: string) : string => (address.includes(':') && !address.startsWith('[') ? `[${address}]` : address);

/** A test's failure, marked where a key would fix it (DS-4). */
function failureOf(error: unknown) : Extract<TestResult, { ok: false }> {
    const reason = error instanceof Error ? error.message : String(error);
    const keyProblem = error instanceof FrameError && (error.reason === 'needs-key' || error.reason === 'key-refused');

    return { ok: false, reason, ...(keyProblem ? { needsPairing: true as const } : {}) };
}

export class EsphomeDriver implements Driver {
    #host!: Host;
    #options!: ConnectionOptions;
    /** The device's MAC, where the connection has one (EH-7). */
    #mac: string | undefined;
    /** A key to give a device that has none (QE-6): the test sets it, instead of reading. */
    #setKey: string | undefined;
    /** The `/metrics` page this connection reads, for one `"via": "metrics"` (EH-11). */
    #metricsUrl: string | undefined;
    /** When the page was last asked for; a failure is said until the next read. */
    #metricsReadAt = Number.NEGATIVE_INFINITY;
    #metricsReading: Promise<void> | undefined;
    #sourcesByEntity = new Map<string, DataSource[]>();
    #entities: Entity[] = [];
    #entitiesById = new Map<string, Entity>();
    #states = new Map<number, EntityState>();
    #connection: EsphomeConnection | undefined;
    #isReady = false;
    /** Why the last connection failed or ended; cleared once the device answers again. */
    #lastError: string | undefined;
    #wake = new Set<() => void>();
    #lastUse = Number.NEGATIVE_INFINITY;
    #running = false;
    #disposed = false;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const address = text(config.host);
        if (address === undefined) {
            throw new Error('esphome: "host" is required (the device, such as 192.168.1.60)');
        }

        const key = text(config.key);
        const port = typeof config.port === 'number' ? config.port : undefined;
        const mac = text(config.mac);

        this.#host = host;
        this.#options = { address, ...(port === undefined ? {} : { port }), ...(key === undefined ? {} : { key }) };
        this.#mac = mac === undefined ? undefined : macOf(mac);
        this.#setKey = text(config.setKey);

        if (config.via === 'metrics') {
            const portPart = port === undefined || port === METRICS_PORT ? '' : `:${port}`;

            this.#metricsUrl = `http://${urlHostOf(address)}${portPart}/metrics`;
        }
    }

    register(source: DataSource) : void {
        const id = entityOptionOf(source);
        if (id === undefined) {
            return;
        }

        const sources = this.#sourcesByEntity.get(id) ?? [];
        sources.push(source);
        this.#sourcesByEntity.set(id, sources);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        try {
            await this.#device();
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            for (const source of due) {
                this.#host.fail(source, reason);
            }

            return;
        }

        for (const source of due) {
            const id = entityOptionOf(source);
            const entity = id === undefined ? undefined : this.#entitiesById.get(id);

            if (id === undefined) {
                this.#host.fail(source, 'the source names no "entity"');
            } else if (!entity) {
                this.#host.fail(source, `the device has no ${id}`);
            } else if (isGuarded(entity)) {
                this.#host.fail(source, GUARDED(entity));
            } else if (entity.domain !== 'button' && valueOf(entity, this.#states.get(entity.key)) === undefined) {
                this.#host.fail(source, `${entity.name} has no value yet`);
            } else {
                this.#host.notify(source);
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const id = entityOptionOf(source);
        const entity = id === undefined ? undefined : this.#entitiesById.get(id);
        // A button has nothing to read: its source only takes `press`.
        if (entity?.domain === 'button') {
            return [];
        }
        const value = entity ? valueOf(entity, this.#states.get(entity.key)) : undefined;

        return value === undefined ? null : [{ value }];
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const id = source ? entityOptionOf(source) : undefined;
        if (id === undefined) {
            throw new Error('the source names no "entity"');
        }

        if (this.#metricsUrl !== undefined) {
            throw new Error(READ_ONLY);
        }

        await this.#device();
        const entity = this.#entitiesById.get(id);
        if (!entity) {
            throw new Error(`the device has no ${id}`);
        }
        if (isGuarded(entity)) {
            throw new Error(GUARDED(entity));
        }

        const packet = packetOf(entity, name, arg, this.#states.get(entity.key));
        if (!packet) {
            return false;
        }
        if (!this.#connection) {
            throw new Error(this.#lastError ?? 'the device is not connected');
        }

        // Done once sent: the device answers with its new state, which the tile follows (EH-4).
        await this.#connection.send(packet);

        return true;
    }

    async choices(parameter: string) : Promise<Choice[]> {
        if (parameter !== 'entity') {
            return [];
        }

        await this.#device();

        return this.#entities.filter(isOffered).map((entity) => {
            const gives = givesOf(entity);

            return {
                value: entityIdOf(entity),
                label: entity.name,
                detail: detailOf(entity, valueOf(entity, this.#states.get(entity.key))),
                ...(gives ? { gives } : {}),
                ...(entity.category === 'diagnostic' ? { isDiagnostic: true as const } : {}),
            };
        });
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const id = entityOptionOf(options);
        if (id === undefined) {
            return { commands: [] };
        }

        await this.#device();
        const entity = this.#entitiesById.get(id);
        const gives = entity ? givesOf(entity) : undefined;

        return { ...(gives ? { gives } : {}), ...(entity ? { label: entity.name } : {}), commands: entity && this.#metricsUrl === undefined ? commandsOf(entity) : [] };
    }

    /**
     * Connects on its own, and reads the device's information and entities (EH-1). A device that
     * works without a key but takes one says so (`canSetKey`, QE-6). With `setKey` in the
     * configuration, the test gives the device that key instead, and then reads with it. Through
     * `/metrics`, it reads the page (EH-11).
     */
    async test() : Promise<TestResult> {
        if (this.#metricsUrl !== undefined) {
            return this.#testMetrics(this.#metricsUrl);
        }

        if (this.#setKey !== undefined) {
            return this.#giveKey(this.#setKey);
        }

        try {
            return await this.#read(this.#options);
        } catch (error) {
            return failureOf(error);
        }
    }

    /** The test's reading: the device's information and entities, through a connection of its own. */
    async #read(options: ConnectionOptions) : Promise<Extract<TestResult, { ok: true }>> {
        const connection = await EsphomeConnection.open(this.#host, options);

        try {
            const info = await connection.deviceInfo();
            this.#checkDevice(info);
            const entities = await connection.listEntities();
            const count = entities.length === 1 ? 'one entity' : `${entities.length} entities`;
            const name = info.friendlyName || info.name;
            const detail = `${name}${info.model ? ` (${info.model})` : ''}, ESPHome ${info.esphomeVersion}: ${count}.`;
            const mac = macOf(info.macAddress);
            const learned: Record<string, string> = {};
            if (this.#mac === undefined && mac !== '') {
                learned.mac = mac;
            }
            if (options.key !== undefined && options.key !== this.#options.key) {
                learned.key = options.key;
            }
            const canSetKey = options.key === undefined && info.apiEncryptionProvisionable;

            return { ok: true, detail, ...(Object.keys(learned).length > 0 ? { config: learned } : {}), ...(canSetKey ? { canSetKey: true as const } : {}) };
        } finally {
            await connection.close();
        }
    }

    /**
     * Gives a device that has no key `key` (QE-6): over a connection encrypted with the well-known
     * setup key, as ESPHome's own client does, then reads with the new key to be sure it took. The
     * new key comes back in `config`, for the connection.
     */
    async #giveKey(key: string) : Promise<TestResult> {
        let keyBytes: Uint8Array;

        try {
            keyBytes = keyBytesOf(key);
        } catch (error) {
            return failureOf(error);
        }

        let setup: EsphomeConnection | undefined;

        try {
            setup = await EsphomeConnection.open(this.#host, { ...this.#options, key: SETUP_KEY });
            const info = await setup.deviceInfo();
            this.#checkDevice(info);
            if (!info.apiEncryptionProvisionable) {
                return { ok: false, reason: HAS_KEY };
            }
            if (!(await setup.setKey(keyBytes))) {
                return { ok: false, reason: 'The device did not take the new key.' };
            }
        } catch (error) {
            if (error instanceof FrameError && error.reason === 'key-refused') {
                return { ok: false, reason: HAS_KEY };
            }
            if (error instanceof FrameError && error.reason === 'no-encryption') {
                return { ok: false, reason: 'The device does not support encryption: give it a key in its YAML (api: encryption: key:) and install it again.' };
            }

            return { ok: false, reason: `Could not give the device a key: ${failureOf(error).reason}` };
        } finally {
            await setup?.close();
        }

        // The device may take a moment before it asks for the new key.
        let last: unknown;
        for (let attempt = 0; attempt < KEY_ATTEMPTS; attempt++) {
            try {
                return await this.#read({ ...this.#options, key });
            } catch (error) {
                last = error;
                await this.#host.sleep(KEY_RETRY_MS);
            }
        }

        return { ok: false, reason: `The device took the new key, but did not answer with it: ${failureOf(last).reason}` };
    }

    async dispose() : Promise<void> {
        this.#disposed = true;
        this.#signal();
        await this.#connection?.close();
    }

    // ---- Through /metrics (EH-11) ---------------------------------------------------------------

    async #testMetrics(url: string) : Promise<TestResult> {
        try {
            const page = await this.#fetchMetrics(url);
            const count = page.entities.length === 1 ? 'one entity' : `${page.entities.length} entities`;

            return { ok: true, detail: `${page.friendlyName ?? page.node ?? this.#options.address}, through /metrics: ${count}.` };
        } catch (error) {
            return failureOf(error);
        }
    }

    async #fetchMetrics(url: string) : Promise<MetricsPage> {
        const response = await this.#host.fetch(url, { timeoutMs: METRICS_TIMEOUT_MS });

        if (response.status === 404) {
            throw new Error(NO_METRICS);
        }
        if (!response.ok) {
            throw new Error(`The device's /metrics page answered ${response.status}.`);
        }

        const page = readMetricsPage(await response.text());
        if (page.entities.length === 0 && page.friendlyName === undefined && page.node === undefined) {
            throw new Error(`${url} is not an ESPHome device's /metrics page.`);
        }

        return page;
    }

    /** The entities and their states from the page, read again once `METRICS_EVERY_MS` has passed. */
    async #pollMetrics(url: string) : Promise<void> {
        if (Date.now() - this.#metricsReadAt < METRICS_EVERY_MS) {
            if (this.#lastError !== undefined) {
                throw new Error(this.#lastError);
            }

            return;
        }

        this.#metricsReading ??= this.#readMetrics(url).finally(() => {
            this.#metricsReading = undefined;
        });

        await this.#metricsReading;
    }

    async #readMetrics(url: string) : Promise<void> {
        this.#metricsReadAt = Date.now();

        try {
            const page = await this.#fetchMetrics(url);

            this.#setEntities([...page.entities]);
            this.#states = new Map(page.states.map((state) => [state.key, state]));
            this.#lastError = undefined;
        } catch (error) {
            this.#lastError = error instanceof Error ? error.message : String(error);
            throw error;
        }
    }

    // ---- The live connection (EH-5) -------------------------------------------------------------

    /** Keeps the connection in use, and waits until it has the entities and their states. */
    async #device() : Promise<void> {
        if (this.#metricsUrl !== undefined) {
            return this.#pollMetrics(this.#metricsUrl);
        }

        this.#lastUse = Date.now();
        this.#keepLive();

        if (this.#isReady) {
            return;
        }
        // The loop keeps trying in the background; until it is back, every use says why.
        if (this.#lastError !== undefined) {
            throw new Error(this.#lastError);
        }

        const woken = new Promise<void>((resolve) => this.#wake.add(resolve));
        await Promise.race([woken, this.#host.sleep(READY_TIMEOUT_MS)]);

        if (this.#isReady) {
            return;
        }

        throw new Error(this.#lastError ?? `the device at ${this.#options.address} did not answer within ${READY_TIMEOUT_MS / 1000} s`);
    }

    /** Wakes whoever waits for the connection: it is ready, or it failed. */
    #signal() : void {
        const waiting = [...this.#wake];
        this.#wake.clear();

        for (const resolve of waiting) {
            resolve();
        }
    }

    #isLive() : boolean {
        return !this.#disposed && Date.now() - this.#lastUse < IDLE_MS;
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
                this.#lastError = error instanceof Error ? error.message : String(error);
                this.#host.log(`esphome: ${this.#lastError}; again in ${retryMs / 1000} s`);
                this.#signal();
            }

            if (!this.#isLive()) {
                break;
            }

            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }
    }

    /** One connection: open, read, subscribe, keep alive, close when idle. Resolves when it closed. */
    async #listen() : Promise<void> {
        const connection = await EsphomeConnection.open(this.#host, this.#options);
        this.#connection = connection;
        let closeReason: string | undefined;
        let closed = false;
        const closing = new Promise<void>((resolve) => {
            connection.onClose((reason) => {
                closed = true;
                closeReason = reason;
                resolve();
            });
        });

        try {
            this.#checkDevice(await connection.deviceInfo());
            this.#setEntities(await connection.listEntities());
            this.#states.clear();
            await connection.subscribeStates((state) => this.#apply(state));
            await this.#firstStates(closing);

            this.#isReady = true;
            this.#lastError = undefined;
            this.#signal();
            this.#notifyAll();

            while (!closed) {
                if (!this.#isLive()) {
                    await connection.close();
                    break;
                }

                await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
                await connection.keepAlive();
            }
        } finally {
            this.#isReady = false;
            this.#connection = undefined;
            await connection.close();
        }

        // Closed by the device, or lost: the loop opens it again.
        if (closeReason !== undefined && this.#isLive()) {
            throw new Error(closeReason);
        }
    }

    /** Waits until every entity with a state has one, or `FIRST_STATES_MS` passed. */
    async #firstStates(closing: Promise<void>) : Promise<void> {
        const deadline = Date.now() + FIRST_STATES_MS;
        const withState = this.#entities.filter((entity) => entity.domain !== 'button');

        while (Date.now() < deadline && withState.some((entity) => !this.#states.has(entity.key))) {
            const stop = await Promise.race([closing.then(() => true), this.#host.sleep(50).then(() => false)]);
            if (stop) {
                return;
            }
        }
    }

    #checkDevice(info: DeviceInfo) : void {
        const mac = macOf(info.macAddress);
        if (this.#mac !== undefined && mac !== '' && mac !== this.#mac) {
            throw new OtherDeviceError(`This is not the device this connection was made for (${this.#mac}), but ${info.friendlyName || info.name} (${mac}).`);
        }
    }

    #setEntities(entities: Entity[]) : void {
        this.#entities = entities;
        this.#entitiesById = new Map();

        for (const entity of entities) {
            if (entity.deviceId === 0) {
                this.#entitiesById.set(entityIdOf(entity), entity);
            }
        }
    }

    #apply(state: EntityState) : void {
        this.#states.set(state.key, state);

        if (!this.#isReady) {
            return;
        }

        const entity = this.#entities.find((each) => each.key === state.key && each.deviceId === state.deviceId);
        if (entity) {
            for (const source of this.#sourcesByEntity.get(entityIdOf(entity)) ?? []) {
                this.#host.notify(source);
            }
        }
    }

    #notifyAll() : void {
        for (const [id, sources] of this.#sourcesByEntity) {
            const entity = this.#entitiesById.get(id);
            const ready = entity !== undefined && valueOf(entity, this.#states.get(entity.key)) !== undefined;

            for (const source of sources) {
                if (ready) {
                    this.#host.notify(source);
                }
            }
        }
    }
}

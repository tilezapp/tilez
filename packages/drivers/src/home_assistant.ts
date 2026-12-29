import {
    describeValue,
    kindOfValue,
    type Choice,
    type CommandArgument,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type HostWebSocket,
    type Reading,
    type Role,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ThermostatState,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { bytesToBase64, hexToHsv, hsvToHex } from '@tilez/util';

// Home Assistant through its REST and WebSocket APIs (docs/specs/home-assistant-driver.md), with a
// long-lived access token as a bearer token.
//
// - A source names an `entity` and, optionally, one of its `attribute`s. The entity is its state; a
//   light or a climate entity read whole is its role's record (device-roles.md DR-2).
// - While the runtime keeps refreshing, the WebSocket API's `subscribe_entities` reports the
//   sources' entities as they change. It is closed after `IDLE_MS` without a refresh, and
//   reconnects with back-off. A refresh asks over HTTP only for what the socket does not deliver.
// - A camera's "Live video" (`attribute: 'stream'`, HA-8) is its HLS stream's address, asked for
//   over the WebSocket at each refresh, for the video tile (video-hls.md).
// - A camera read whole is its still (HA-7), fetched at each refresh and given as a `data:` URL:
//   the shells are secure origins, which would not load an `http://` picture from the LAN.
// - Commands are service calls on the entity: the light's (LT-4) and the thermostat's (DR-6), and
//   each service of its domain that targets it, by name.

/** No refresh for this long: nothing uses the instance, so the socket is closed. */
export const IDLE_MS = 120_000;
const WATCH_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Home Assistant starts a camera's stream when asked for it: the first answer took 10.6 s (video-hls.md §1). */
const ASK_TIMEOUT_MS = 30_000;
/** A camera's still can take a while: the camera makes it when asked. */
const PICTURE_TIMEOUT_MS = 20_000;
/** Home Assistant refused the token (401, 403): a new one fixes it (HA-13). */
class TokenRefusedError extends Error {}

const DEFAULT_PORT = 8123;
/** Up to this many entities are read one by one; more, and all of them at once. */
const FEW = 5;

interface Entity {
    id: string;
    domain: string;
    state: string;
    attributes: Record<string, unknown>;
}

interface ServiceField {
    required?: boolean;
    selector?: Record<string, unknown>;
    filter?: { supported_features?: number[]; attribute?: Record<string, unknown[]> };
    /** A section of fields (`advanced_fields`), not a field. */
    fields?: unknown;
}

interface Service {
    fields: Record<string, ServiceField>;
    /** The entities it acts on; undefined for a service that targets none (`reload`). */
    targets: { domain?: string[]; supported_features?: number[] }[] | undefined;
}

/** By domain, then by service. */
type Services = Map<string, Map<string, Service>>;

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) : string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const number = (value: unknown) : number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown) : string[] | undefined => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : undefined);

/** An entity as `/api/states` gives it, or undefined for anything else. */
export function entityOf(raw: unknown) : Entity | undefined {
    if (!isRecord(raw) || typeof raw.entity_id !== 'string' || !raw.entity_id.includes('.')) {
        return undefined;
    }

    return { id: raw.entity_id, domain: raw.entity_id.split('.')[0]!, state: typeof raw.state === 'string' ? raw.state : String(raw.state), attributes: isRecord(raw.attributes) ? { ...raw.attributes } : {} };
}

const nameOf = (entity: Entity) : string => text(entity.attributes.friendly_name) ?? entity.id;
const features = (entity: Entity) : number => number(entity.attributes.supported_features) ?? 0;
const hasFeature = (entity: Entity, feature: number) : boolean => (features(entity) & feature) === feature;

/** Domains whose state is a number when it reads as one. */
const NUMERIC: ReadonlySet<string> = new Set(['sensor', 'number', 'input_number', 'counter']);

/**
 * Domains whose state is `on` or `off`. Elsewhere `off` is one state of others: a `select`'s
 * option, a water heater's operation, an `update` with none to install.
 */
const ON_OFF: ReadonlySet<string> = new Set(['light', 'switch', 'binary_sensor', 'input_boolean', 'fan', 'siren', 'remote', 'humidifier', 'automation', 'script', 'group']);

/** The climate entity's features (Home Assistant's `ClimateEntityFeature`). */
const CLIMATE = { temperature: 1, range: 2 } as const;

const HVAC_LABELS: Readonly<Record<string, string>> = { off: 'Off', heat: 'Heat', cool: 'Cool', heat_cool: 'Heat and cool', auto: 'Auto', dry: 'Dry', fan_only: 'Fan only' };

/** What the entity is (device-roles.md §3), by its domain. */
function roleOf(entity: Entity) : Role | undefined {
    return entity.domain === 'light' ? 'light' : entity.domain === 'climate' ? 'thermostat' : undefined;
}

/** The entity's state as a source reads it (HA-3): a number where it is one, no value for `unknown`. */
function stateValue(entity: Entity) : unknown {
    if (entity.state === 'unknown') {
        return null;
    }
    const value = Number(entity.state);

    return NUMERIC.has(entity.domain) && entity.state.trim() !== '' && Number.isFinite(value) ? value : entity.state;
}

/** What the entity's state gives. */
function stateGives(entity: Entity) : ValueInfo {
    if (entity.domain === 'camera') {
        return { kind: 'image' };
    }
    const value = stateValue(entity);
    if (typeof value === 'number') {
        const unit = text(entity.attributes.unit_of_measurement);
        return unit ? { kind: 'number', unit } : { kind: 'number' };
    }

    return (value === 'on' || value === 'off') && ON_OFF.has(entity.domain) ? { kind: 'onOff' } : { kind: 'text' };
}

/** What an attribute gives: a list as text, and `on` or `off` as text (a light's `effect`); true and false switch. */
function attributeGives(value: unknown, unit?: string) : ValueInfo | undefined {
    return Array.isArray(value) || value === 'on' || value === 'off' ? { kind: 'text' } : kindOfValue(value, unit);
}

/** The color modes in which a light takes a color rather than a white (Home Assistant's `ColorMode`). */
const COLOR_MODES: ReadonlySet<string> = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);

const colorModes = (entity: Entity) : string[] => strings(entity.attributes.supported_color_modes) ?? [];
const dims = (entity: Entity) : boolean => colorModes(entity).some((mode) => mode !== 'onoff');
const whites = (entity: Entity) : boolean => colorModes(entity).includes('color_temp');
const colors = (entity: Entity) : boolean => colorModes(entity).some((mode) => COLOR_MODES.has(mode));

/** A light's record (LT-1), each where the light has it now. */
function lightOf(entity: Entity) : Record<string, unknown> {
    const { attributes } = entity;
    const record: Record<string, unknown> = { switch: entity.state === 'on' ? 'on' : entity.state === 'off' ? 'off' : null };
    const brightness = number(attributes.brightness);
    if (brightness !== undefined) {
        record.level = Math.round((brightness / 255) * 100);
    }
    const kelvin = number(attributes.color_temp_kelvin);
    if (kelvin !== undefined) {
        record.colorTemperature = Math.round(kelvin);
    }
    const hs = Array.isArray(attributes.hs_color) ? attributes.hs_color.map(number) : [];
    if (hs[0] !== undefined && hs[1] !== undefined) {
        record.color = hsvToHex({ h: hs[0], s: hs[1] / 100, v: 1 });
    }
    const mode = text(attributes.color_mode);
    if (mode === 'color_temp') {
        record.colorMode = 'CT';
    } else if (mode !== undefined && COLOR_MODES.has(mode)) {
        record.colorMode = 'RGB';
    }

    return record;
}

type SetpointField = 'temperature' | 'target_temp_low' | 'target_temp_high';

/**
 * The set point that applies (DR-7): the single one where the entity has it; of a range, the low
 * end (heating), and the high end in cool mode.
 */
function setpointField(entity: Entity) : SetpointField | undefined {
    const { attributes } = entity;
    if (number(attributes.temperature) !== undefined || (hasFeature(entity, CLIMATE.temperature) && !hasFeature(entity, CLIMATE.range))) {
        return 'temperature';
    }
    if (number(attributes.target_temp_low) !== undefined || number(attributes.target_temp_high) !== undefined || hasFeature(entity, CLIMATE.range)) {
        return entity.state === 'cool' ? 'target_temp_high' : 'target_temp_low';
    }

    return undefined;
}

/** What a thermostat is doing, from `hvac_action` (Home Assistant's `HVACAction`). */
function thermostatState(entity: Entity) : ThermostatState | undefined {
    const action = text(entity.attributes.hvac_action);
    if (action === undefined) {
        return entity.state === 'off' ? 'off' : undefined;
    }

    return action === 'heating' || action === 'preheating' || action === 'defrosting' ? 'heating' : action === 'cooling' ? 'cooling' : action === 'off' ? 'off' : 'idle';
}

/** A thermostat's record (DR-5), in the instance's unit. */
function thermostatOf(entity: Entity, unit: '°C' | '°F') : Record<string, unknown> {
    const { attributes } = entity;
    const field = setpointField(entity);
    const state = thermostatState(entity);
    const humidity = number(attributes.current_humidity);

    return {
        temperature: number(attributes.current_temperature) ?? null,
        setpoint: field ? (number(attributes[field]) ?? null) : null,
        mode: entity.state,
        ...(state ? { state } : {}),
        ...(humidity !== undefined ? { humidity } : {}),
        unit,
    };
}

/** The entity read whole (HA-3): its state; for a light or a thermostat, its role's record beside its state and attributes. */
export function entityValue(entity: Entity, unit: '°C' | '°F') : unknown {
    const role = roleOf(entity);
    if (role === undefined) {
        return stateValue(entity);
    }

    return { ...entity.attributes, state: entity.state, ...(role === 'light' ? lightOf(entity) : thermostatOf(entity, unit)) };
}

/** Attributes not offered: how Home Assistant shows an entity, not what it is. `entity_picture` may carry a token. */
/** The camera's live stream, as its source names it: not an attribute of Home Assistant's (HA-8). */
export const STREAM = 'stream';
/** The camera entity's feature for a stream (Home Assistant's `CameraEntityFeature.STREAM`). */
const CAMERA_STREAM = 2;
const streams = (entity: Entity) : boolean => entity.domain === 'camera' && hasFeature(entity, CAMERA_STREAM);

const HIDDEN_ATTRIBUTES: ReadonlySet<string> = new Set(['friendly_name', 'icon', 'entity_picture', 'supported_features', 'attribution', 'access_token', 'assumed_state']);

/** An attribute's unit, where the entity says it (`temperature_unit`) or it is a climate's temperature. */
function attributeUnit(entity: Entity, name: string, temperatureUnit: string) : string | undefined {
    const own = text(entity.attributes[`${name}_unit`]);
    if (own !== undefined) {
        return own;
    }
    if ((entity.domain === 'climate' || entity.domain === 'water_heater') && /temp/.test(name)) {
        return temperatureUnit;
    }

    return /humidity/.test(name) ? '%' : undefined;
}

/** "current_temperature" as "Current temperature". */
const words = (name: string) : string => {
    const spaced = name.replace(/_/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

// ---- Services as commands (HA-4) ------------------------------------------------------------------

/** The services `/api/services` lists, by domain. */
export function servicesOf(raw: unknown) : Services {
    const services: Services = new Map();
    for (const item of Array.isArray(raw) ? raw : []) {
        if (!isRecord(item) || typeof item.domain !== 'string' || !isRecord(item.services)) {
            continue;
        }
        const byName = new Map<string, Service>();
        for (const [name, service] of Object.entries(item.services)) {
            if (!isRecord(service)) {
                continue;
            }
            const target = isRecord(service.target) ? service.target : undefined;
            byName.set(name, {
                fields: isRecord(service.fields) ? (service.fields as Record<string, ServiceField>) : {},
                targets: target ? (Array.isArray(target.entity) ? target.entity.filter(isRecord) : []) : undefined,
            });
        }
        services.set(item.domain, byName);
    }

    return services;
}

/** Whether the service acts on the entity: it targets the entity's domain, and the entity has the features it needs. */
function targets(service: Service, entity: Entity) : boolean {
    if (service.targets === undefined) {
        return false;
    }

    return service.targets.length === 0 || service.targets.some((each) =>
        (each.domain === undefined || each.domain.includes(entity.domain))
        && (each.supported_features === undefined || each.supported_features.some((feature) => hasFeature(entity, feature))));
}

/** Whether a field applies to the entity, by its filter. */
function applies(field: ServiceField, entity: Entity) : boolean {
    const { filter } = field;
    if (filter?.supported_features && !filter.supported_features.some((feature) => hasFeature(entity, feature))) {
        return false;
    }
    for (const [name, values] of Object.entries(filter?.attribute ?? {})) {
        const have = entity.attributes[name];
        const list = Array.isArray(have) ? have : [have];
        if (!list.some((each) => values.includes(each))) {
            return false;
        }
    }

    return true;
}

/** Fields that only change how a service does its work, never an argument. */
const MODIFIERS: ReadonlySet<string> = new Set(['transition', 'flash', 'cycle']);

/** A service's fields, those in its sections (`advanced_fields`) among them, without the modifiers. */
function fieldsOf(fields: Record<string, ServiceField>) : [string, ServiceField][] {
    return Object.entries(fields).flatMap(([name, field]) : [string, ServiceField][] =>
        isRecord(field.fields) ? fieldsOf(field.fields as Record<string, ServiceField>) : MODIFIERS.has(name) ? [] : [[name, field]]);
}

/**
 * The field a service's one argument goes in (HA-4): its one required field, or, where none is
 * required, its only field; none for a service without fields (or whose only field the entity does
 * not have). Undefined for a service that needs more than one value.
 */
function argumentField(service: Service, entity: Entity) : { name?: string; field?: ServiceField } | undefined {
    const fields = fieldsOf(service.fields);
    const required = fields.filter(([, field]) => field.required === true && applies(field, entity));
    if (required.length > 1 || (required.length === 0 && fields.length > 1)) {
        return undefined;
    }
    const chosen = required[0] ?? fields.find(([, field]) => applies(field, entity));

    return chosen ? { name: chosen[0], field: chosen[1] } : {};
}

/** The list a field picks from, from the entity: `options` for `option`, `hvac_modes` for `hvac_mode`, `source_list` for `source`. */
function listFor(entity: Entity, field: string, selector: Record<string, unknown>) : string[] | undefined {
    const state = isRecord(selector.state) ? selector.state : undefined;
    const name = text(state?.attribute) ?? field;
    for (const key of [name === 'option' ? 'options' : `${name}s`, `${name}_list`, name === 'operation_mode' ? 'operation_list' : '']) {
        const list = key === '' ? undefined : strings(entity.attributes[key]);
        if (list) {
            return list;
        }
    }

    return undefined;
}

/** A field's argument, from its selector and the entity's own range or list (HA-4). */
function argumentOf(entity: Entity, name: string, field: ServiceField, temperatureUnit: string) : CommandArgument {
    const selector = field.selector ?? {};
    const { attributes } = entity;
    // A number entity's value: its range (Home Assistant's selector says text).
    if (name === 'value' && number(attributes.min) !== undefined && number(attributes.max) !== undefined) {
        const unit = text(attributes.unit_of_measurement);
        const step = number(attributes.step);
        return { kind: 'number', min: number(attributes.min)!, max: number(attributes.max)!, ...(step !== undefined ? { step } : {}), ...(unit ? { unit } : {}) };
    }
    if (name === 'temperature' && number(attributes.min_temp) !== undefined) {
        const step = number(attributes.target_temp_step);
        return { kind: 'number', unit: temperatureUnit, min: number(attributes.min_temp)!, ...(number(attributes.max_temp) !== undefined ? { max: number(attributes.max_temp)! } : {}), ...(step !== undefined ? { step } : {}) };
    }
    const list = listFor(entity, name, selector);
    if (list) {
        return { kind: 'text', values: list.map((value) => ({ value, label: entity.domain === 'climate' && name === 'hvac_mode' ? (HVAC_LABELS[value] ?? words(value)) : value })) };
    }
    if (isRecord(selector.number)) {
        const { min, max, step, unit_of_measurement: unit } = selector.number;
        return {
            kind: 'number',
            ...(number(min) !== undefined ? { min: number(min)! } : {}),
            ...(number(max) !== undefined ? { max: number(max)! } : {}),
            ...(number(step) !== undefined ? { step: number(step)! } : {}),
            ...(text(unit) ? { unit: text(unit)! } : {}),
        };
    }
    if (isRecord(selector.select) && Array.isArray(selector.select.options)) {
        return {
            kind: 'text',
            values: selector.select.options.flatMap((option) => (typeof option === 'string' ? [{ value: option }] : isRecord(option) && typeof option.value === 'string' ? [{ value: option.value, ...(text(option.label) ? { label: text(option.label)! } : {}) }] : [])),
        };
    }
    if ('boolean' in selector) {
        return { kind: 'text', values: [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }] };
    }

    return { kind: 'text' };
}

/** An argument as the service's field takes it. */
function fieldValue(argument: CommandArgument, arg: unknown, name: string) : unknown {
    if (argument.kind === 'number') {
        const value = Number(arg);
        if (!Number.isFinite(value)) {
            throw new Error(`${name} takes a number`);
        }
        return value;
    }
    if (argument.values?.some((each) => each.value === 'true') && argument.values.length === 2) {
        return arg === true || arg === 'true';
    }

    return String(arg);
}

/** A call: a service of a domain, with its fields beside the entity. */
interface Call {
    domain: string;
    service: string;
    data: Record<string, unknown>;
}

/**
 * A set point in °F as Home Assistant will turn it into a whole hundredth of a °C. It converts a
 * set point to the device's unit, and a Plugwise Anna refuses one that is not on its 0.01 °C
 * steps: 73 °F, 22.777778 °C, answers 500 "Error communicating with API" (QHA-1). Less than
 * 0.01 °F off, so harmless to a device that works in °F.
 */
export function onHundredthOfCelsius(fahrenheit: number) : number {
    const celsius = Math.round(((fahrenheit - 32) / 1.8) * 100) / 100;

    return Number((celsius * 1.8 + 32).toFixed(4));
}

const clamp = (value: number, min: number | undefined, max: number | undefined) : number => Math.min(max ?? value, Math.max(min ?? value, value));

/** A role's command as a call (LT-4, DR-6), or undefined where the entity does not take it. */
function roleCall(entity: Entity, services: Services, name: string, arg: unknown, temperatureUnit: string) : Call | undefined {
    const domain = services.get(entity.domain);
    const has = (service: string) : boolean => {
        const found = domain?.get(service);
        return found !== undefined && targets(found, entity);
    };
    const call = (service: string, data: Record<string, unknown> = {}) : Call => ({ domain: entity.domain, service, data });
    const light = entity.domain === 'light';

    switch (name) {
        case 'on':
        case 'off':
            return has('turn_on') && has('turn_off') ? call(name === 'on' ? 'turn_on' : 'turn_off') : undefined;
        case 'setLevel': {
            const level = Number(arg);
            if (!light || !dims(entity) || !Number.isFinite(level)) {
                return undefined;
            }
            return level <= 0 ? call('turn_off') : call('turn_on', { brightness_pct: Math.round(clamp(level, 0, 100)) });
        }
        case 'setColorTemperature': {
            const kelvin = Number(arg);
            if (!light || !whites(entity) || !Number.isFinite(kelvin)) {
                return undefined;
            }
            return call('turn_on', { color_temp_kelvin: Math.round(clamp(kelvin, number(entity.attributes.min_color_temp_kelvin), number(entity.attributes.max_color_temp_kelvin))) });
        }
        case 'setColor': {
            if (!light || !colors(entity)) {
                return undefined;
            }
            const hsv = typeof arg === 'string' ? hexToHsv(arg) : undefined;
            if (!hsv) {
                throw new Error('setColor takes a color as #rrggbb');
            }
            return call('turn_on', { hs_color: [Math.round(hsv.h * 10) / 10, Math.round(hsv.s * 1000) / 10] });
        }
        // The thermostat tile's command (tiles.md TP-6), on the set point that applies (DR-7).
        case 'set_setpoint': {
            const field = entity.domain === 'climate' ? setpointField(entity) : undefined;
            if (field === undefined || !has('set_temperature')) {
                return undefined;
            }
            const asked = Number(arg);
            if (!Number.isFinite(asked)) {
                throw new Error('set_setpoint takes a number of degrees');
            }
            // On the entity's step, without a float's tail (20.1 rather than 20.099999999999998).
            const step = number(entity.attributes.target_temp_step);
            const onStep = step ? Number((Math.round(asked / step) * step).toFixed(6)) : asked;
            const setpoint = temperatureUnit === '°F' ? onHundredthOfCelsius(onStep) : onStep;
            if (field === 'temperature') {
                return call('set_temperature', { temperature: setpoint });
            }
            // A range is set whole: the other end as it is.
            const low = field === 'target_temp_low' ? setpoint : number(entity.attributes.target_temp_low);
            const high = field === 'target_temp_high' ? setpoint : number(entity.attributes.target_temp_high);
            return call('set_temperature', { ...(low !== undefined ? { target_temp_low: low } : {}), ...(high !== undefined ? { target_temp_high: high } : {}) });
        }
        // The thermostat role's (device-roles.md DR-6).
        case 'set_mode':
            return entity.domain === 'climate' && has('set_hvac_mode') ? call('set_hvac_mode', { hvac_mode: String(arg) }) : undefined;
        default:
            return undefined;
    }
}

/** The commands an entity takes (HA-4): its role's, then each service of its domain that targets it. */
export function commandsOf(entity: Entity, services: Services, temperatureUnit: string) : CommandInfo[] {
    const commands: CommandInfo[] = [];
    const takes = (name: string, arg?: unknown) : boolean => {
        try {
            return roleCall(entity, services, name, arg, temperatureUnit) !== undefined;
        } catch {
            return true;
        }
    };
    if (takes('on')) {
        commands.push({ name: 'on' }, { name: 'off' });
    }
    if (takes('setLevel', 50)) {
        commands.push({ name: 'setLevel', argument: { kind: 'number', unit: '%', min: 0, max: 100 } });
    }
    if (takes('setColorTemperature', 4000)) {
        const min = number(entity.attributes.min_color_temp_kelvin);
        const max = number(entity.attributes.max_color_temp_kelvin);
        commands.push({ name: 'setColorTemperature', argument: { kind: 'number', unit: 'K', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) } });
    }
    if (takes('setColor', '#ffffff')) {
        commands.push({ name: 'setColor', argument: { kind: 'text' } });
    }
    if (takes('set_setpoint', 20)) {
        const step = number(entity.attributes.target_temp_step);
        const min = number(entity.attributes.min_temp);
        const max = number(entity.attributes.max_temp);
        commands.push({ name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: temperatureUnit, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(step !== undefined ? { step } : {}) } });
    }
    const modes = strings(entity.attributes.hvac_modes);
    if (modes && takes('set_mode', modes[0])) {
        commands.push({ name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: modes.map((mode) => ({ value: mode, label: HVAC_LABELS[mode] ?? words(mode) })) } });
    }
    for (const [name, service] of services.get(entity.domain) ?? []) {
        const chosen = targets(service, entity) ? argumentField(service, entity) : undefined;
        if (chosen) {
            commands.push({ name, label: words(name), ...(chosen.name && chosen.field ? { argument: { ...argumentOf(entity, chosen.name, chosen.field, temperatureUnit), ...(chosen.field.required === true ? {} : { isOptional: true }) } } : {}) });
        }
    }

    return commands;
}

/** The call a command makes, or undefined for a command the entity does not take. */
export function callOf(entity: Entity, services: Services, name: string, arg: unknown, temperatureUnit: string) : Call | undefined {
    const role = roleCall(entity, services, name, arg, temperatureUnit);
    if (role) {
        return role;
    }
    const service = services.get(entity.domain)?.get(name);
    const chosen = service && targets(service, entity) ? argumentField(service, entity) : undefined;
    if (!chosen) {
        return undefined;
    }
    // A field the service does not require is left out when empty: an alarm's code.
    if (!chosen.name || !chosen.field || (chosen.field.required !== true && (arg === undefined || arg === null || arg === ''))) {
        return { domain: entity.domain, service: name, data: {} };
    }

    return { domain: entity.domain, service: name, data: { [chosen.name]: fieldValue(argumentOf(entity, chosen.name, chosen.field, temperatureUnit), arg, name) } };
}

const entityIdOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.entity);
const attributeOf = (source: Readonly<Record<string, unknown>>) : string | undefined => text(source.attribute);

export class HomeAssistantDriver implements Driver {
    #host!: Host;
    #base = '';
    #socketUrl = '';
    #token = '';
    #unit: '°C' | '°F' | undefined;
    #services: Services | undefined;
    #sourcesByEntity = new Map<string, DataSource[]>();
    #entities = new Map<string, Entity>();
    /** The entities the open socket delivers. */
    #live = new Set<string>();
    /** Each camera's still, as a `data:` URL (HA-7). */
    #pictures = new Map<string, string>();
    /** Each camera's stream address (HA-8). */
    #streams = new Map<string, string>();
    #session: SocketSession | undefined;
    #lastRefresh = Number.NEGATIVE_INFINITY;
    #running = false;
    #socket: HostWebSocket | undefined;
    #disposed = false;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const address = text(config.host)?.replace(/\/+$/, '');
        if (address === undefined) {
            throw new Error('homeassistant: "host" is required (Home Assistant, such as 192.168.1.10)');
        }
        const token = text(config.token);
        if (token === undefined) {
            throw new Error('homeassistant: "token" is required (a long-lived access token, made in your profile under Security)');
        }
        // An address, with the port it gives or the connection's; or a URL as it is.
        const port = number(config.port) ?? DEFAULT_PORT;
        const hasPort = /^\[.*\]:\d+$/.test(address) || /^[^:[\]]+:\d+$/.test(address);

        this.#host = host;
        this.#base = /^https?:\/\//i.test(address) ? address : `http://${hasPort ? address : `${address.includes(':') && !address.startsWith('[') ? `[${address}]` : address}:${port}`}`;
        this.#socketUrl = `${this.#base.replace(/^http/i, 'ws')}/api/websocket`;
        this.#token = token;
    }

    register(source: DataSource) : void {
        const id = entityIdOf(source);
        if (id === undefined) {
            return;
        }
        const sources = this.#sourcesByEntity.get(id) ?? [];
        sources.push(source);
        this.#sourcesByEntity.set(id, sources);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        this.#lastRefresh = Date.now();
        this.#keepLive();
        this.#session?.follow([...this.#sourcesByEntity.keys()]);

        const wanted = [...new Set(due.map(entityIdOf).filter((id) => id !== undefined))];
        const asked = wanted.filter((id) => !this.#live.has(id));
        try {
            await this.#temperatureUnit();
            await this.#readEntities(asked);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            for (const source of due) {
                this.#host.fail(source, reason);
            }

            return;
        }

        const failedPictures = await this.#readPictures(due);
        const failedStreams = await this.#readStreams(due);

        for (const source of due) {
            const id = entityIdOf(source);
            const entity = id === undefined ? undefined : this.#entities.get(id);
            const pictureFailure = id === undefined ? undefined : failedPictures.get(id);
            if (id === undefined) {
                this.#host.fail(source, 'the source names no "entity"');
            } else if (!entity) {
                this.#host.fail(source, `Home Assistant has no entity ${id}`);
            } else if (entity.state === 'unavailable') {
                this.#host.fail(source, `${nameOf(entity)} is not available`);
            } else if (pictureFailure !== undefined && attributeOf(source) === undefined) {
                this.#host.fail(source, pictureFailure);
            } else if (attributeOf(source) === STREAM && failedStreams.has(id)) {
                this.#host.fail(source, failedStreams.get(id)!);
            } else {
                this.#host.notify(source);
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const id = entityIdOf(source);
        const entity = id === undefined ? undefined : this.#entities.get(id);
        if (!entity) {
            return null;
        }
        const attribute = attributeOf(source);

        if (attribute === undefined && entity.domain === 'camera') {
            return [{ value: this.#pictures.get(entity.id) ?? null }];
        }
        if (attribute === STREAM && entity.domain === 'camera') {
            return [{ value: this.#streams.get(entity.id) ?? null }];
        }

        return [{ value: attribute === undefined ? entityValue(entity, this.#unit ?? '°C') : (entity.attributes[attribute] ?? null) }];
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const id = source ? entityIdOf(source) : undefined;
        if (id === undefined) {
            throw new Error('the source names no "entity"');
        }
        const entity = this.#entities.get(id) ?? (await this.#fetchEntity(id));
        const call = callOf(entity, await this.#serviceList(), name, arg, await this.#temperatureUnit());
        if (!call) {
            return false;
        }

        // Home Assistant answers with the states the call changed: taken in at once.
        const changed = await this.#request('POST', `/api/services/${encodeURIComponent(call.domain)}/${encodeURIComponent(call.service)}`, { entity_id: id, ...call.data });
        for (const raw of Array.isArray(changed) ? changed : []) {
            const each = entityOf(raw);
            if (each) {
                this.#entities.set(each.id, each);
                this.#notify(each.id);
            }
        }

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'entity') {
            const [entities, areas] = await Promise.all([this.#fetchAll(), this.#areaNames()]);

            return [...entities.values()]
                .map((entity) : Choice => {
                    const detail = [entity.domain, areas.get(entity.id), entity.state === 'unavailable' ? 'not available' : undefined].filter((part) => part !== undefined).join(' · ');
                    // What it is, and what its attributes give, so that a light is offered what switches (T-10).
                    // An attribute that is true or false does not switch anything: a media player's
                    // `is_volume_muted` would make it fit a light.
                    const offers = [...new Set([roleOf(entity) ?? stateGives(entity).kind, ...(streams(entity) ? ['video' as const] : []), ...Object.entries(entity.attributes).flatMap(([name, value]) => {
                        const gives = HIDDEN_ATTRIBUTES.has(name) ? undefined : attributeGives(value);
                        return gives && gives.kind !== 'onOff' ? [gives.kind] : [];
                    })])];

                    return { value: entity.id, label: nameOf(entity), ...(detail !== '' ? { detail } : {}), offers };
                })
                .sort((a, b) => a.label.localeCompare(b.label));
        }
        if (parameter !== 'attribute') {
            return [];
        }

        const entity = await this.#fetchEntity(entityIdOf(chosen));
        const unit = await this.#temperatureUnit();

        const stream: Choice[] = streams(entity) ? [{ value: STREAM, label: 'Live video', detail: 'the camera\'s stream, for the video tile', gives: { kind: 'video' } }] : [];

        return [...stream, ...Object.entries(entity.attributes).filter(([name]) => !HIDDEN_ATTRIBUTES.has(name)).map(([name, value]) => {
            const valueUnit = attributeUnit(entity, name, unit);
            const gives = attributeGives(value, valueUnit);

            return { value: name, label: words(name), detail: describeValue(value, valueUnit), ...(gives ? { gives } : {}) };
        })];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const entity = await this.#fetchEntity(entityIdOf(options));
        const unit = await this.#temperatureUnit();
        const attribute = attributeOf(options);
        const value = attribute === undefined ? undefined : entity.attributes[attribute];
        const gives: ValueInfo | undefined = attribute === undefined
            ? (roleOf(entity) ? { kind: roleOf(entity)! } : stateGives(entity))
            : attribute === STREAM && streams(entity) ? { kind: 'video' } : attributeGives(value, attributeUnit(entity, attribute, unit));

        return { ...(gives ? { gives } : {}), label: nameOf(entity), commands: commandsOf(entity, await this.#serviceList(), unit) };
    }

    async test() : Promise<TestResult> {
        try {
            const config = await this.#get('/api/config');
            const entities = await this.#fetchAll();
            const version = isRecord(config) ? text(config.version) : undefined;
            const place = isRecord(config) ? text(config.location_name) : undefined;
            const count = entities.size === 1 ? 'one entity' : `${entities.size} entities`;

            return { ok: true, detail: `Home Assistant${version ? ` ${version}` : ''}${place ? `, ${place}` : ''}: ${count}.` };
        } catch (error) {
            // A new token fixes a refused one (driver-setup DS-4, HA-13).
            return { ok: false, reason: error instanceof Error ? error.message : String(error), ...(error instanceof TokenRefusedError ? { needsPairing: true as const } : {}) };
        }
    }

    async dispose() : Promise<void> {
        this.#disposed = true;
        await this.#socket?.close();
    }

    // ---- HTTP -------------------------------------------------------------------------------------

    /** JSON as answered; plain text with `as: 'text'`; undefined for a 404 with `missing: 'allowed'`. */
    async #request(method: string, path: string, body?: unknown, options: { missing?: 'allowed'; as?: 'text' } = {}) : Promise<unknown> {
        const response = await this.#host.fetch(`${this.#base}${path}`, {
            method,
            headers: { Authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            timeoutMs: REQUEST_TIMEOUT_MS,
        });
        if (response.status === 401 || response.status === 403) {
            throw new TokenRefusedError('Home Assistant refused the token: make a long-lived access token in your profile (Security) and enter it again.');
        }
        if (response.status === 404 && options.missing === 'allowed') {
            return undefined;
        }
        if (!response.ok) {
            // Home Assistant's own words where it gives them ("Failed setting HVACMode, set a schedule first").
            const answer = await response.text().catch(() => '');
            const message = (() => {
                try {
                    const parsed = JSON.parse(answer) as unknown;
                    return isRecord(parsed) ? text(parsed.message) : undefined;
                } catch {
                    return undefined;
                }
            })();
            throw new Error(message ? `Home Assistant: ${message}` : `${path} answered ${response.status}`);
        }
        const answer = await response.text();

        return options.as === 'text' ? answer : answer === '' ? undefined : (JSON.parse(answer) as unknown);
    }

    #get(path: string) : Promise<unknown> {
        return this.#request('GET', path);
    }

    async #fetchAll() : Promise<Map<string, Entity>> {
        const listed = await this.#get('/api/states');
        const entities = new Map<string, Entity>();
        for (const raw of Array.isArray(listed) ? listed : []) {
            const entity = entityOf(raw);
            if (entity) {
                entities.set(entity.id, entity);
            }
        }

        return entities;
    }

    async #fetchEntity(id: string | undefined) : Promise<Entity> {
        if (id === undefined) {
            throw new Error('choose an entity first');
        }
        const entity = entityOf(await this.#request('GET', `/api/states/${encodeURIComponent(id)}`, undefined, { missing: 'allowed' }));
        if (!entity) {
            throw new Error(`Home Assistant has no entity ${id}`);
        }

        return entity;
    }

    /** These entities read now: one by one when they are few, else all of them; each one's sources told. */
    async #readEntities(ids: readonly string[]) : Promise<void> {
        if (ids.length === 0) {
            return;
        }
        if (ids.length > FEW) {
            const all = await this.#fetchAll();
            for (const id of ids) {
                if (!all.has(id)) {
                    this.#entities.delete(id);
                }
            }
            for (const [id, entity] of all) {
                if (this.#sourcesByEntity.has(id) && !this.#live.has(id)) {
                    this.#entities.set(id, entity);
                }
            }
            return;
        }
        const read = await Promise.all(ids.map(async (id) => [id, entityOf(await this.#request('GET', `/api/states/${encodeURIComponent(id)}`, undefined, { missing: 'allowed' }))] as const));
        for (const [id, entity] of read) {
            if (entity) {
                this.#entities.set(id, entity);
            } else {
                this.#entities.delete(id);
            }
        }
    }

    /**
     * The stills of the due sources' cameras (HA-7), each fetched with the token; a camera whose
     * still cannot be had is returned with the reason. Not one that is unavailable.
     */
    async #readPictures(due: readonly DataSource[]) : Promise<Map<string, string>> {
        const cameras = [...new Set(due.filter((source) => attributeOf(source) === undefined).map(entityIdOf))]
            .flatMap((id) => (id === undefined ? [] : [this.#entities.get(id)]))
            .filter((entity): entity is Entity => entity !== undefined && entity.domain === 'camera' && entity.state !== 'unavailable');
        const failed = new Map<string, string>();
        await Promise.all(cameras.map(async (camera) => {
            try {
                this.#pictures.set(camera.id, await this.#picture(camera.id));
            } catch (error) {
                failed.set(camera.id, `${nameOf(camera)}: no picture (${error instanceof Error ? error.message : String(error)})`);
            }
        }));

        return failed;
    }

    /**
     * The stream addresses of the due sources' cameras (HA-8), asked for at each refresh: Home
     * Assistant gives the same one while the stream runs, and a new one once it has stopped. A
     * camera whose address cannot be had is returned with the reason.
     */
    async #readStreams(due: readonly DataSource[]) : Promise<Map<string, string>> {
        const ids = [...new Set(due.filter((source) => attributeOf(source) === STREAM).map(entityIdOf))]
            .filter((id): id is string => id !== undefined && this.#entities.get(id)?.domain === 'camera' && this.#entities.get(id)?.state !== 'unavailable');
        const failed = new Map<string, string>();
        await Promise.all(ids.map(async (id) => {
            try {
                const answer = await this.#ask({ type: 'camera/stream', entity_id: id, format: 'hls' });
                const url = isRecord(answer) ? text(answer.url) : undefined;
                if (url === undefined) {
                    throw new Error('no address');
                }
                this.#streams.set(id, /^https?:\/\//i.test(url) ? url : `${this.#base}${url}`);
            } catch (error) {
                this.#streams.delete(id);
                failed.set(id, `${nameOf(this.#entities.get(id)!)}: no live video (${error instanceof Error ? error.message : String(error)})`);
            }
        }));

        return failed;
    }

    /** One question on the WebSocket API: on the open socket where there is one, else on one of its own. */
    async #ask(message: Record<string, unknown>) : Promise<unknown> {
        const timeout = (asked: Promise<unknown>) : Promise<unknown> => Promise.race([asked, this.#host.sleep(ASK_TIMEOUT_MS).then(() => {
            throw new Error('Home Assistant did not answer');
        })]);
        if (this.#session?.authenticated) {
            return timeout(this.#session.ask(message));
        }
        const socket = await this.#host.ws(this.#socketUrl);
        const session = new SocketSession(socket, this.#token, { changed: () => {}, delivered: () => {}, log: (line) => this.#host.log(line) });
        socket.onMessage((each) => {
            if (typeof each === 'string') {
                session.receive(each);
            }
        });
        try {
            return await timeout(session.ask(message));
        } finally {
            await socket.close();
        }
    }

    /** A camera's still now, as Home Assistant's camera proxy gives it, as a `data:` URL. */
    async #picture(id: string) : Promise<string> {
        const response = await this.#host.fetch(`${this.#base}/api/camera_proxy/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${this.#token}` }, timeoutMs: PICTURE_TIMEOUT_MS });
        if (!response.ok) {
            throw new Error(`answered ${response.status}`);
        }
        const type = response.headers['content-type']?.split(';')[0]?.trim();

        return `data:${type?.startsWith('image/') ? type : 'image/jpeg'};base64,${bytesToBase64(await response.bytes())}`;
    }

    async #serviceList() : Promise<Services> {
        this.#services ??= servicesOf(await this.#get('/api/services'));

        return this.#services;
    }

    /** The instance's temperature unit, which a climate entity's temperatures are in; °C where it does not say. */
    async #temperatureUnit() : Promise<'°C' | '°F'> {
        if (this.#unit === undefined) {
            const config = await this.#get('/api/config');
            const units = isRecord(config) && isRecord(config.unit_system) ? config.unit_system : {};
            this.#unit = units.temperature === '°F' ? '°F' : '°C';
        }

        return this.#unit;
    }

    async #areaNames() : Promise<Map<string, string>> {
        const names = new Map<string, string>();
        try {
            const rendered = await this.#request('POST', '/api/template', { template: '{% for s in states %}{{ s.entity_id }}\t{{ area_name(s.entity_id) or "" }}\n{% endfor %}' }, { as: 'text' });
            for (const line of typeof rendered === 'string' ? rendered.split('\n') : []) {
                const [id, area] = line.split('\t');
                if (id && area) {
                    names.set(id.trim(), area.trim());
                }
            }
        } catch {
            // Without them the entities are listed all the same, only without their areas.
        }

        return names;
    }

    #notify(id: string) : void {
        for (const source of this.#sourcesByEntity.get(id) ?? []) {
            this.#host.notify(source);
        }
    }

    // ---- Live updates (HA-5) ------------------------------------------------------------------------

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
                this.#host.log(`websocket: ${error instanceof Error ? error.message : String(error)}; again in ${retryMs / 1000} s`);
            }
            if (!this.#isLive()) {
                break;
            }
            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }
    }

    /** One connection: open, authenticate, subscribe, apply changes, ping, close when idle. Resolves when it closed. */
    async #listen() : Promise<void> {
        const socket = await this.#host.ws(this.#socketUrl);
        this.#socket = socket;
        let closed = false;
        const closing = new Promise<void>((resolve) => {
            socket.onClose(() => {
                closed = true;
                resolve();
            });
        });
        const session = new SocketSession(socket, this.#token, {
            changed: (id, entity) => this.#apply(id, entity),
            delivered: (ids) => {
                this.#live = new Set(ids);
            },
            log: (message) => this.#host.log(message),
        });
        this.#session = session;
        session.follow([...this.#sourcesByEntity.keys()]);
        socket.onMessage((message) => {
            if (typeof message === 'string') {
                session.receive(message);
            }
        });

        try {
            while (!closed) {
                if (!this.#isLive() || !session.ping()) {
                    await socket.close();
                    break;
                }
                await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
            }
            await closing;
        } finally {
            this.#session = undefined;
            this.#socket = undefined;
            this.#live = new Set();
        }
    }

    /** One entity's new state, or its removal. */
    #apply(id: string, entity: Entity | undefined) : void {
        if (entity) {
            this.#entities.set(id, entity);
        } else {
            this.#entities.delete(id);
        }
        this.#notify(id);
    }
}

/** What a socket session tells the driver. */
interface SessionEvents {
    /** An entity's new state; undefined when it was removed. */
    changed(id: string, entity: Entity | undefined) : void;
    /** The entities whose states the subscription delivers now. */
    delivered(ids: string[]) : void;
    log(message: string) : void;
}

/**
 * The conversation on Home Assistant's WebSocket API: `auth` with the token, then
 * `subscribe_entities` for the entities followed, again when they change. It takes in the
 * compressed states (`a` whole, `c` changed, `r` removed), and pings.
 */
export class SocketSession {
    #socket: HostWebSocket;
    #token: string;
    #on: SessionEvents;
    #nextId = 0;
    #authenticated = false;
    #onAuthenticated: (() => void)[] = [];
    /** Questions asked (`ask`), by their id. */
    #asked = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
    #following: string[] = [];
    #subscribed: string[] | undefined;
    #subscription: number | undefined;
    #pinged: number | undefined;
    /** The states as subscribed, kept to apply the changes to. */
    #states = new Map<string, Entity>();

    constructor(socket: HostWebSocket, token: string, on: SessionEvents) {
        this.#socket = socket;
        this.#token = token;
        this.#on = on;
    }

    /** The entities to follow; subscribes again when they are not those subscribed. */
    follow(ids: readonly string[]) : void {
        this.#following = [...ids].sort();
        this.#subscribe();
    }

    get authenticated() : boolean {
        return this.#authenticated;
    }

    /** One question (`camera/stream`), once authenticated: its `result`, or Home Assistant's refusal. */
    ask(message: Record<string, unknown>) : Promise<unknown> {
        const asking = () : Promise<unknown> => new Promise((resolve, reject) => {
            this.#asked.set(this.#send(message), { resolve, reject });
        });
        if (this.#authenticated) {
            return asking();
        }

        return new Promise((resolve, reject) => {
            this.#onAuthenticated.push(() => void asking().then(resolve, reject));
        });
    }

    /** Sends a ping; false when the last one had no answer, the connection then being dead. */
    ping() : boolean {
        if (!this.#authenticated) {
            return true;
        }
        if (this.#pinged !== undefined) {
            return false;
        }
        this.#pinged = this.#send({ type: 'ping' });

        return true;
    }

    receive(packet: string) : void {
        let message: unknown;
        try {
            message = JSON.parse(packet) as unknown;
        } catch {
            return;
        }
        if (!isRecord(message)) {
            return;
        }
        switch (message.type) {
            case 'auth_required':
                void this.#socket.send(JSON.stringify({ type: 'auth', access_token: this.#token })).catch(() => {
                    // A socket that closes is reconnected by the driver's loop.
                });
                break;
            case 'auth_ok':
                this.#authenticated = true;
                this.#subscribe();
                for (const waiting of this.#onAuthenticated.splice(0)) {
                    waiting();
                }
                break;
            case 'auth_invalid':
                this.#on.log(`websocket: the token was refused (${text(message.message) ?? 'auth_invalid'})`);
                void this.#socket.close();
                break;
            case 'pong':
                if (message.id === this.#pinged) {
                    this.#pinged = undefined;
                }
                break;
            case 'result': {
                const asked = typeof message.id === 'number' ? this.#asked.get(message.id) : undefined;
                if (asked) {
                    this.#asked.delete(message.id as number);
                    if (message.success === false) {
                        asked.reject(new Error(isRecord(message.error) ? (text(message.error.message) ?? 'refused') : 'refused'));
                    } else {
                        asked.resolve(message.result);
                    }
                    break;
                }
                if (message.id === this.#subscription && message.success === false) {
                    this.#on.log(`websocket: subscribe_entities refused: ${JSON.stringify(message.error)}`);
                }
                break;
            }
            case 'event':
                if (message.id === this.#subscription && isRecord(message.event)) {
                    this.#event(message.event);
                }
                break;
        }
    }

    #subscribe() : void {
        if (!this.#authenticated || (this.#subscribed !== undefined && this.#subscribed.join() === this.#following.join())) {
            return;
        }
        if (this.#subscription !== undefined) {
            this.#send({ type: 'unsubscribe_events', subscription: this.#subscription });
            this.#subscription = undefined;
        }
        this.#subscribed = this.#following;
        this.#states.clear();
        this.#on.delivered([]);
        if (this.#following.length > 0) {
            this.#subscription = this.#send({ type: 'subscribe_entities', entity_ids: this.#following });
        }
    }

    /** `a`: entities whole; `c`: what changed (`+` new, `-` attributes gone); `r`: entities removed. */
    #event(event: Record<string, unknown>) : void {
        if (isRecord(event.a)) {
            for (const [id, compressed] of Object.entries(event.a)) {
                if (isRecord(compressed)) {
                    this.#set(id, typeof compressed.s === 'string' ? compressed.s : String(compressed.s), isRecord(compressed.a) ? { ...compressed.a } : {});
                }
            }
            this.#on.delivered([...this.#states.keys()]);
        }
        if (isRecord(event.c)) {
            for (const [id, diff] of Object.entries(event.c)) {
                const known = this.#states.get(id);
                if (!known || !isRecord(diff)) {
                    continue;
                }
                const added = isRecord(diff['+']) ? diff['+'] : {};
                const removed = isRecord(diff['-']) ? (strings(diff['-'].a) ?? []) : [];
                const attributes = { ...known.attributes, ...(isRecord(added.a) ? added.a : {}) };
                for (const name of removed) {
                    delete attributes[name];
                }
                this.#set(id, added.s === undefined ? known.state : String(added.s), attributes);
            }
        }
        for (const id of strings(event.r) ?? []) {
            this.#states.delete(id);
            this.#on.changed(id, undefined);
        }
    }

    #set(id: string, state: string, attributes: Record<string, unknown>) : void {
        const entity = entityOf({ entity_id: id, state, attributes });
        if (entity) {
            this.#states.set(id, entity);
            // A copy: the driver's own may be changed by a command's answer.
            this.#on.changed(id, { ...entity, attributes: { ...entity.attributes } });
        }
    }

    #send(message: Record<string, unknown>) : number {
        const id = ++this.#nextId;
        this.#socket.send(JSON.stringify({ id, ...message })).catch(() => {
            // A socket that closes is reconnected by the driver's loop.
        });

        return id;
    }
}

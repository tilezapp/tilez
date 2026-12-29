import { parsePrometheus, type PrometheusSample } from '@tilez/util';
import { COLOR_MODE, type Domain, type Entity, type EntityState } from './esphome_messages.ts';

// An ESPHome device's `/metrics` page (ESPHome's `prometheus:`; esphome-driver spec §1, §1.3, EH-11)
// as the entities and states the native API gives, so the driver reads either the same way. Written
// from ESPHome's `prometheus_handler.cpp` (the `dev` branch, read 2026-11-21) and the page
// of a real water level sensor (§1.3).
//
// What the page does not say is left at what the API calls "none": no entity categories, units only
// on sensors, no ranges or options, a light's color temperature, a climate's modes. Domains the
// driver does not read (locks, valves, texts, events, …) are left out.

/**
 * A sensor's decimals where the page has no value to count them in: rounding to this many keeps a
 * value as written, and it is more than `givesOf` passes on (driver-setup DS-9).
 */
export const UNKNOWN_DECIMALS = 10;

/** The decimals a value is written with (`0.980`: 3), as ESPHome writes a sensor's accuracy. */
function decimalsIn(text: string | undefined) : number {
    if (text === undefined || !/^-?\d+(\.\d+)?$/.test(text)) {
        return UNKNOWN_DECIMALS;
    }

    const point = text.indexOf('.');

    return point < 0 ? 0 : text.length - point - 1;
}

/** The domains of the page, by their metrics' prefix; the longest first, so `text_sensor` is not `text`. */
const PREFIXES: readonly (readonly [string, Domain])[] = (['binary_sensor', 'text_sensor', 'sensor', 'switch', 'fan', 'light', 'cover', 'climate', 'number', 'select'] as const)
    .map((domain) => [`esphome_${domain}_`, domain] as const);

export interface MetricsPage {
    /** The device's friendly name, as its samples' `friendly_name` label gives it. */
    readonly friendlyName: string | undefined;
    /** The device's node name (`water-level`). */
    readonly node: string | undefined;
    readonly entities: readonly Entity[];
    readonly states: readonly EntityState[];
}

/** One entity's samples, by what they measure (`value`, `failed`, `color`, …). */
interface Gathered {
    readonly domain: Domain;
    readonly objectId: string;
    readonly name: string;
    readonly fields: Map<string, PrometheusSample[]>;
}

function gather(samples: readonly PrometheusSample[]) : Gathered[] {
    const byEntity = new Map<string, Gathered>();

    for (const sample of samples) {
        const prefix = PREFIXES.find(([candidate]) => sample.name.startsWith(candidate));
        const name = sample.labels.name;

        if (!prefix || name === undefined || name === '') {
            continue;
        }

        const [text, domain] = prefix;
        const field = sample.name.slice(text.length);
        const id = `${domain}/${name}`;
        const gathered = byEntity.get(id) ?? { domain, objectId: sample.labels.id ?? '', name, fields: new Map() };

        byEntity.set(id, gathered);
        gathered.fields.set(field, [...(gathered.fields.get(field) ?? []), sample]);
    }

    return [...byEntity.values()];
}

const first = (entity: Gathered, field: string) : PrometheusSample | undefined => entity.fields.get(field)?.[0];

const numberOf = (entity: Gathered, field: string) : number | undefined => first(entity, field)?.value;

const isOn = (entity: Gathered, field: string) : boolean => numberOf(entity, field) === 1;

/** A field's samples by one of their labels: a light's `channel`, a climate's `category`. */
function byLabel<Value>(entity: Gathered, field: string, label: string, valueOf: (sample: PrometheusSample) => Value) : Map<string, Value> {
    const values = new Map<string, Value>();

    for (const sample of entity.fields.get(field) ?? []) {
        const name = sample.labels[label];

        if (name !== undefined) {
            values.set(name, valueOf(sample));
        }
    }

    return values;
}

const sampleValue = (sample: PrometheusSample) : number => sample.value;

/** An entity and its state from its samples; undefined for one without the samples its domain needs. */
function entityOf(gathered: Gathered, key: number) : { entity: Entity; state: EntityState } | undefined {
    const common = { key, objectId: gathered.objectId, name: gathered.name, icon: '', deviceClass: '', category: 'none' as const, disabledByDefault: false, deviceId: 0 };
    const value = numberOf(gathered, 'value');
    // A sensor, number or cover without a value has a `failed` of 1, and no value line.
    const missing = isOn(gathered, 'failed') || (value === undefined && gathered.domain !== 'light' && gathered.domain !== 'climate');
    const stateOf = { key, deviceId: 0, missing };
    const text = first(gathered, 'value')?.labels.value ?? '';

    switch (gathered.domain) {
        case 'sensor':
            return {
                entity: { ...common, domain: 'sensor', unit: first(gathered, 'value')?.labels.unit ?? '', accuracyDecimals: decimalsIn(first(gathered, 'value')?.text), stateClass: 'none' },
                state: { ...stateOf, domain: 'sensor', value: value ?? Number.NaN },
            };

        case 'number':
            return {
                entity: { ...common, domain: 'number', min: 0, max: 0, step: 0, unit: '', mode: 'auto' },
                state: { ...stateOf, domain: 'number', value: value ?? Number.NaN },
            };

        case 'binary_sensor':
            return { entity: { ...common, domain: 'binary_sensor', isStatus: false }, state: { ...stateOf, domain: 'binary_sensor', value: value === 1 } };

        case 'switch':
            return { entity: { ...common, domain: 'switch', assumedState: false }, state: { ...stateOf, domain: 'switch', value: value === 1 } };

        case 'text_sensor':
            return { entity: { ...common, domain: 'text_sensor' }, state: { ...stateOf, domain: 'text_sensor', value: text } };

        case 'select':
            return { entity: { ...common, domain: 'select', options: [] }, state: { ...stateOf, domain: 'select', value: text } };

        case 'fan':
            return {
                entity: {
                    ...common,
                    domain: 'fan',
                    supportsOscillation: first(gathered, 'oscillation') !== undefined,
                    supportsSpeed: first(gathered, 'speed') !== undefined,
                    supportsDirection: false,
                    speedCount: 0,
                    presetModes: [],
                },
                state: {
                    ...stateOf,
                    domain: 'fan',
                    value: { on: value === 1, oscillating: isOn(gathered, 'oscillation'), speedLevel: numberOf(gathered, 'speed') ?? 0, direction: 'forward', presetMode: '' },
                },
            };

        case 'cover':
            return {
                entity: { ...common, domain: 'cover', supportsPosition: true, supportsTilt: first(gathered, 'tilt') !== undefined, supportsStop: false, assumedState: false },
                state: { ...stateOf, domain: 'cover', value: { position: value ?? Number.NaN, tilt: numberOf(gathered, 'tilt') ?? 0, operation: 'idle' } },
            };

        case 'light':
            return lightOf(gathered, common, stateOf);

        case 'climate':
            return climateOf(gathered, common, stateOf);

        case 'button':
            return undefined;
    }
}

type Common = Pick<Entity, 'key' | 'objectId' | 'name' | 'icon' | 'deviceClass' | 'category' | 'disabledByDefault' | 'deviceId'>;
type StateCommon = Pick<EntityState, 'key' | 'deviceId' | 'missing'>;

/**
 * A light: `esphome_light_state`, and `esphome_light_color` per `channel`. The page writes each
 * channel times the light's state and brightness (ESPHome's `as_rgbw`), so the color is scaled back
 * up to its brightest, as the API gives it.
 */
function lightOf(gathered: Gathered, common: Common, stateOf: StateCommon) : { entity: Entity; state: EntityState } | undefined {
    const state = first(gathered, 'state');
    if (!state) {
        return undefined;
    }

    const channels = byLabel(gathered, 'color', 'channel', sampleValue);
    const hasRgb = channels.has('r') || channels.has('g') || channels.has('b');
    let mode: number = COLOR_MODE.onOff;

    if (channels.has('brightness')) {
        mode |= COLOR_MODE.brightness;
    }
    if (hasRgb) {
        mode |= COLOR_MODE.rgb;
    }
    if (channels.has('w')) {
        mode |= COLOR_MODE.white;
    }

    const [red, green, blue] = [channels.get('r') ?? 0, channels.get('g') ?? 0, channels.get('b') ?? 0];
    const brightest = Math.max(red, green, blue);
    const scale = (channel: number) : number => (brightest > 0 ? channel / brightest : 1);

    return {
        entity: { ...common, domain: 'light', colorModes: [mode], minMireds: 0, maxMireds: 0, effects: [] },
        state: {
            ...stateOf,
            missing: false,
            domain: 'light',
            value: {
                on: state.value === 1,
                brightness: channels.get('brightness') ?? (state.value === 1 ? 1 : 0),
                colorMode: mode,
                colorBrightness: 1,
                red: scale(red),
                green: scale(green),
                blue: scale(blue),
                white: channels.get('w') ?? 0,
                colorTemperature: 0,
                effect: '',
            },
        },
    };
}

/**
 * A climate: its numbers per `category` (`esphome_climate_value`), its mode, action, fan mode,
 * preset and swing as a `setting_value` label (`esphome_climate_setting`), and which numbers it has
 * none of now (`esphome_climate_failed`). The page writes the settings as ESPHome's names (`HEAT`):
 * here in the API's words (`heat`). Its modes and ranges of fan modes and presets are not on the page.
 */
function climateOf(gathered: Gathered, common: Common, stateOf: StateCommon) : { entity: Entity; state: EntityState } | undefined {
    const values = byLabel(gathered, 'value', 'category', sampleValue);
    const settings = byLabel(gathered, 'setting', 'category', (sample) => (sample.labels.setting_value ?? '').toLowerCase());
    const failed = byLabel(gathered, 'failed', 'category', (sample) => sample.value === 1);
    const mode = settings.get('mode');

    if (mode === undefined) {
        return undefined;
    }

    const has = (category: string) : boolean => values.has(category) || failed.has(category);
    const number = (category: string) : number => values.get(category) ?? Number.NaN;
    const listed = (category: string) : string[] => {
        const setting = settings.get(category);

        return setting === undefined || setting === '' ? [] : [setting];
    };

    return {
        entity: {
            ...common,
            domain: 'climate',
            supportsCurrentTemperature: has('current_temperature'),
            supportsTwoPointTarget: values.has('target_temperature_low'),
            supportsAction: settings.has('action'),
            supportsCurrentHumidity: has('current_humidity'),
            supportsTargetHumidity: has('target_humidity'),
            modes: [],
            fanModes: listed('fan_mode'),
            customFanModes: [],
            swingModes: listed('swing_mode'),
            presets: listed('preset'),
            customPresets: [],
            minTemperature: values.get('minimum_temperature') ?? 0,
            maxTemperature: values.get('maximum_temperature') ?? 0,
            targetStep: 0,
            temperatureUnit: 'celsius',
        },
        state: {
            ...stateOf,
            missing: false,
            domain: 'climate',
            value: {
                mode,
                currentTemperature: number('current_temperature'),
                targetTemperature: number('target_temperature'),
                targetTemperatureLow: number('target_temperature_low'),
                targetTemperatureHigh: number('target_temperature_high'),
                action: settings.get('action') ?? '',
                fanMode: settings.get('fan_mode') ?? '',
                customFanMode: '',
                swingMode: settings.get('swing_mode') ?? '',
                preset: settings.get('preset') ?? '',
                customPreset: '',
                currentHumidity: number('current_humidity'),
                targetHumidity: number('target_humidity'),
            },
        },
    };
}

/** A `/metrics` page as entities and their states, in the page's order. */
export function readMetricsPage(text: string) : MetricsPage {
    const samples = parsePrometheus(text);
    const labelled = samples.find((sample) => sample.name.startsWith('esphome_'))?.labels;
    const entities: Entity[] = [];
    const states: EntityState[] = [];

    for (const gathered of gather(samples)) {
        const read = entityOf(gathered, entities.length + 1);

        if (read) {
            entities.push(read.entity);
            states.push(read.state);
        }
    }

    return { friendlyName: labelled?.friendly_name || undefined, node: labelled?.node || undefined, entities, states };
}

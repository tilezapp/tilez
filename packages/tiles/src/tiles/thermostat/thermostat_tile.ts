import type { CommandArgument, CommandValue, Reading, ThermostatState } from '@tilez/driver-sdk';
import type { GaugeStyle, ThermostatMode, ThermostatModeKind, TileOf } from '@tilez/model';
import type { IconDefinition } from '../../elements/icon.ts';
import { lastNumber, lastValue } from '../../values/readings.ts';
import { isSameValue } from '../status/status_tile.ts';
import { DEFAULT_VALUE_COLOR, formatTileNumber, gaugeLookOf, type ValueTileContent } from '../value/value_tile.ts';

/**
 * The legacy `thermostat` tile (`ThermostatTile.cs`): a gauge (10 to 30, blue-yellow-red by
 * default) with the temperature in the middle and the set point below, drawn as a value tile's
 * gauge (`valueTileElements`). A tap opens the set-point picker (`setpoint_picker.tsx`).
 *
 * Set up one of two ways (device-roles.md TH-1): a thermostat, whose one source is read whole as the
 * thermostat role (its temperature, set point, mode and state, DR-5), taking `set_setpoint` and
 * `set_mode`; or separate values, a source each, the set point's command chosen (`set_setpoint`
 * when left out), perhaps one for cooling beside it, a mode and a state (thermostat-tile.md TV-1).
 * The dial names the mode, an icon beside it shows what the thermostat is doing (TV-9).
 *
 * The legacy tile meant 10 to 30, but read `min` and `max` from the absent `gauge` option, which
 * made both 0, so it never drew the value arc. This one draws it.
 */

export type ThermostatTile = TileOf<'thermostat'>;

type ThermostatOptions = ThermostatTile['options'];
type ByValues = Extract<ThermostatOptions, { temperature: unknown }>;

/** The tile's options set up from separate values (TH-1), or undefined for a thermostat. */
export function byValuesOf(options: ThermostatOptions) : ByValues | undefined {
    return 'temperature' in options ? options : undefined;
}

/** The names of the sources of a thermostat's values; undefined for one it does not have. */
export interface ThermostatSources {
    readonly temperature: string;
    readonly setpoint: string;
    readonly cooling?: string | undefined;
    readonly mode?: string | undefined;
    readonly state?: string | undefined;
}

/** The sources the tile's commands go to (TV-14): each value's own, unless it is set through another. */
export function sendingNamesOf(options: ThermostatOptions) : Pick<ThermostatSources, 'setpoint' | 'cooling' | 'mode'> {
    if (!('temperature' in options)) {
        return { setpoint: options.source, mode: options.source };
    }

    const { setpoint, cooling, mode } = options;

    return { setpoint: setpoint.through ?? setpoint.source, cooling: cooling?.through ?? cooling?.source, mode: mode?.through ?? mode?.source };
}

/** The sources of the tile's values: a thermostat's one for the temperature, the set point and the mode. */
export function sourceNamesOf(options: ThermostatOptions) : ThermostatSources {
    if (!('temperature' in options)) {
        return { temperature: options.source, setpoint: options.source, mode: options.source };
    }

    return {
        temperature: options.temperature.source,
        setpoint: options.setpoint.source,
        cooling: options.cooling?.source,
        mode: options.mode?.source,
        state: options.state?.source,
    };
}

/** The modes the tile allows (TV-4), as its options list them; none: every mode the device names. */
export function allowedModesOf(options: ThermostatOptions) : readonly ThermostatMode[] {
    return 'temperature' in options ? (options.mode?.modes ?? []) : options.modes;
}

/** The number formats of the temperature and the set point: a thermostat's one for both. */
export function numberFormatsOf(options: ThermostatOptions) : { temperature: string; setpoint: string } {
    return 'temperature' in options ? { temperature: options.temperature.numberFormat, setpoint: options.setpoint.numberFormat } : { temperature: options.numberFormat, setpoint: options.numberFormat };
}

export interface ThermostatTileData {
    temperature: number | null;
    /** The one there is; the heating one where there is a `cooling` too (TV-16). */
    setpoint: number | null;
    /** The cooling set point, where the tile has one. */
    cooling?: number | null | undefined;
    /** The mode as the device names it (`heat`), where it has one. */
    mode?: string | undefined;
    state?: ThermostatState | undefined;
}

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const numberOrNull = (value: unknown) : number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const STATES: ReadonlySet<string> = new Set(['heating', 'cooling', 'idle', 'fan', 'off']);

/** What a thermostat's reading says, read whole (DR-5); nothing known for anything else. */
export function thermostatData(readings: Reading[] | null | undefined) : ThermostatTileData {
    const record = lastValue(readings);
    if (!isRecord(record)) {
        return { temperature: null, setpoint: null };
    }

    return {
        temperature: numberOrNull(record.temperature),
        setpoint: numberOrNull(record.setpoint),
        ...(typeof record.mode === 'string' && record.mode !== '' ? { mode: record.mode } : {}),
        ...(typeof record.state === 'string' && STATES.has(record.state) ? { state: record.state as ThermostatState } : {}),
    };
}

/** A source's usual words for a state (TV-6). */
const STATE_WORDS: Readonly<Record<string, ThermostatState>> = { heating: 'heating', heat: 'heating', cooling: 'cooling', cool: 'cooling', idle: 'idle', fan: 'fan', off: 'off', false: 'idle' };

/** What a value of the state's source means (TV-6): by the tile's list, else by the usual words, on as the tile says. */
export function stateOfValue(value: unknown, options: Pick<NonNullable<ByValues['state']>, 'onMeans' | 'values'>) : ThermostatState | undefined {
    const listed = options.values.find((each) => isSameValue(each.value, value));

    if (listed) {
        return listed.is;
    }

    const word = String(value).trim().toLowerCase();

    return word === 'on' || word === 'true' ? options.onMeans : STATE_WORDS[word];
}

/** The readings of separate values, one source each; left out for a value the tile does not have. */
export interface SeparateReadings {
    readonly temperature: Reading[] | null | undefined;
    readonly setpoint: Reading[] | null | undefined;
    readonly cooling?: Reading[] | null | undefined;
    readonly mode?: Reading[] | null | undefined;
    readonly state?: Reading[] | null | undefined;
}

/** What separate values say: a number each, the mode as a text, and the state in its own words (TV-6). */
export function separateData(options: ByValues, readings: SeparateReadings) : ThermostatTileData {
    const mode = lastValue(readings.mode);
    const isMode = typeof mode === 'string' || typeof mode === 'number' || typeof mode === 'boolean';
    const state = options.state ? stateOfValue(lastValue(readings.state), options.state) : undefined;

    return {
        temperature: lastNumber(readings.temperature),
        setpoint: lastNumber(readings.setpoint),
        ...(options.cooling ? { cooling: lastNumber(readings.cooling) } : {}),
        ...(isMode && mode !== '' ? { mode: String(mode) } : {}),
        ...(state ? { state } : {}),
    };
}

/** The usual words for a mode, by what it is (TV-4). */
const MODE_WORDS: Readonly<Record<string, ThermostatModeKind>> = { auto: 'auto', heat_cool: 'auto', heat: 'heat', 'emergency heat': 'heat', cool: 'cool', off: 'off', dry: 'other', fan: 'other', fan_only: 'other', 'fan only': 'other' };
const MODE_NAMES: Readonly<Record<Exclude<ThermostatModeKind, 'other'>, string>> = { auto: 'Auto', heat: 'Heat', cool: 'Cool', off: 'Off' };

/** What the device calls an allowed mode; undefined for one that says neither its value nor what it is. */
function modeValueOf(mode: ThermostatMode) : string | number | boolean | undefined {
    return mode.value ?? (mode.is === 'other' ? undefined : mode.is);
}

/** What the device's mode is (TV-4): as the tile's list says, else by its word; undefined for none, or one nobody knows. */
export function modeKindOf(mode: string | undefined, allowed: readonly ThermostatMode[]) : ThermostatModeKind | undefined {
    if (mode === undefined) {
        return undefined;
    }

    const listed = allowed.find((each) => {
        const value = modeValueOf(each);

        return value !== undefined && isSameValue(value, mode);
    });

    return listed?.is ?? MODE_WORDS[mode.trim().toLowerCase()];
}

/** A mode in words, where nothing names it: as the device does (`fan_only`), capitalized. */
export function modeLabel(mode: string) : string {
    return `${mode.slice(0, 1).toUpperCase()}${mode.slice(1)}`.replaceAll('_', ' ');
}

/** A mode on the card: what choosing it sends, and its name. */
export interface ThermostatModeChoice {
    readonly value: string | number | boolean;
    readonly label: string;
    /** The mode it is in now. */
    readonly isCurrent: boolean;
    /** Shown because it is in it now, but not one the tile allows (TV-4). */
    readonly isFixed?: true | undefined;
}

/**
 * The modes the card offers (TV-4): those the tile allows, in its order, as far as the command takes
 * them where it names its values; without a list, all of the command's.
 */
export function modeChoicesOf(allowed: readonly ThermostatMode[], commandValues: readonly CommandValue[], mode: string | undefined) : ThermostatModeChoice[] {
    const isCurrent = (value: string | number | boolean) : boolean => isSameValue(value, mode);
    const namedByCommand = (value: string | number | boolean) : string | undefined => commandValues.find((each) => isSameValue(each.value, value))?.label;

    if (allowed.length === 0) {
        return commandValues.map((each) => ({ value: String(each.value), label: each.label ?? modeLabel(String(each.value)), isCurrent: isCurrent(each.value) }));
    }

    const choices: ThermostatModeChoice[] = [];

    for (const each of allowed) {
        const value = modeValueOf(each);

        if (value === undefined || (commandValues.length > 0 && !commandValues.some((taken) => isSameValue(taken.value, value)))) {
            continue;
        }

        const usualName = each.is === undefined || each.is === 'other' ? undefined : MODE_NAMES[each.is];

        choices.push({ value, label: each.name ?? namedByCommand(value) ?? usualName ?? modeLabel(String(value)), isCurrent: isCurrent(value) });
    }

    if (mode !== undefined && choices.length > 0 && !choices.some((choice) => choice.isCurrent)) {
        choices.push({ value: mode, label: namedByCommand(mode) ?? modeLabel(mode), isCurrent: true, isFixed: true });
    }

    return choices;
}

/** The name of the mode it is in, for the tile: the card's; undefined without a mode. */
export function modeNameOf(allowed: readonly ThermostatMode[], commandValues: readonly CommandValue[], mode: string | undefined) : string | undefined {
    if (mode === undefined) {
        return undefined;
    }

    return modeChoicesOf(allowed, commandValues, mode).find((choice) => choice.isCurrent)?.label ?? modeLabel(mode);
}

const FLAME = 'fire';
const SNOWFLAKE = 'snowflake';
const HEATING_COLOR = '#ff8a3d';
const COOLING_COLOR = '#4fb3ff';
const FAN = 'fan';
const FAN_COLOR = '#5ec4b6';
const PAUSE = 'circle-pause';
const RESTING_COLOR = '#808080';
const HEATING_MODES: ReadonlySet<string> = new Set(['heat', 'emergency heat']);

/**
 * The icon for what it is doing (TH-2, the owner; thermostat-tile.md TV-9): an orange flame while it
 * heats and a blue snowflake while it cools, whatever the mode; a fan while it only moves the air.
 * At rest, gray, the mode's own (a flame in heat mode, a snowflake in cool mode), and a pause sign in
 * another. Nothing while it is off, or where nobody knows.
 */
export function stateIconOf(mode: string | undefined, state: ThermostatState | undefined) : { name: string; color: string } | undefined {
    if (state === 'heating') {
        return { name: FLAME, color: HEATING_COLOR };
    }
    if (state === 'cooling') {
        return { name: SNOWFLAKE, color: COOLING_COLOR };
    }
    if (state === 'fan') {
        return { name: FAN, color: FAN_COLOR };
    }
    if (mode !== undefined && HEATING_MODES.has(mode)) {
        return { name: FLAME, color: RESTING_COLOR };
    }
    if (mode === 'cool') {
        return { name: SNOWFLAKE, color: RESTING_COLOR };
    }
    if (mode !== 'off' && state === 'idle') {
        return { name: PAUSE, color: RESTING_COLOR };
    }

    return undefined;
}

/**
 * What a source shows at once after a command (device-roles.md TH-4): a thermostat's record with the
 * set point or mode changed, else the value alone. A new mode forgets what the thermostat was doing
 * (`state`) until it says: else a flame of heating would stay over a mode of cooling until the next
 * reading (the Mac's thermostat tile results, note 1).
 */
export function sentReadings(readings: Reading[] | null | undefined, isRole: boolean, key: 'setpoint' | 'mode', value: unknown) : Reading[] {
    const record = lastValue(readings);
    if (!isRole || !isRecord(record)) {
        return [{ value }];
    }

    const { state: _state, ...rest } = record;

    return [{ value: key === 'mode' ? { ...rest, mode: value } : { ...record, [key]: value } }];
}

/** Which set point: the only one, or the heating one where there are two; or the cooling one. */
export type SetpointKey = 'setpoint' | 'cooling';

/** The color a set point has where there are two (TV-8, TV-10). */
export const SETPOINT_COLORS: Readonly<Record<SetpointKey, string>> = { setpoint: HEATING_COLOR, cooling: COOLING_COLOR };

/**
 * The set points that apply (TV-8, the owner): none while it is off. Else the only one; of two, the
 * mode's, both in auto, and none in a mode without one, such as dry. Both where the mode is not
 * known, as nothing says which.
 */
export function setpointsFor(hasCooling: boolean, mode: ThermostatModeKind | undefined) : readonly SetpointKey[] {
    if (mode === 'off') {
        return [];
    }
    if (!hasCooling || mode === 'heat') {
        return ['setpoint'];
    }
    if (mode === 'cool') {
        return ['cooling'];
    }

    return mode === 'other' ? [] : ['setpoint', 'cooling'];
}

export interface ThermostatLook {
    /** The state's icon, loaded (`stateIconOf`). */
    stateIcon?: IconDefinition | undefined;
    /** The mode's name (`modeNameOf`). */
    modeName?: string | undefined;
}

export function thermostatTileContent(tile: ThermostatTile, data: ThermostatTileData, locale: string | undefined, textColor = DEFAULT_VALUE_COLOR, gaugeStyle: GaugeStyle = 'ticks', look: ThermostatLook = {}) : ValueTileContent {
    const { gauge } = tile.options;
    const byValues = byValuesOf(tile.options);
    const formats = numberFormatsOf(tile.options);
    // A thermostat's set point with a degree sign; separate values with the unit chosen, none by default.
    const unit = byValues ? byValues.setpoint.unit : '°';
    const mode = modeKindOf(data.mode, allowedModesOf(tile.options));
    const stateColor = stateIconOf(mode, data.state)?.color;
    const keys = setpointsFor(byValues?.cooling !== undefined, mode);
    const setpoints = keys.map((key) => (key === 'cooling' ? (data.cooling ?? null) : data.setpoint));
    const hasBoth = keys.length > 1;
    const isKnown = setpoints.some((setpoint) => setpoint !== null);
    const setpointText = isKnown ? setpoints.map((setpoint) => formatTileNumber(setpoint, formats.setpoint, locale)).join(' – ') : formatTileNumber(null, formats.setpoint, locale);
    const marksSetpoints = gauge.look?.markSecond ?? true;

    return {
        numberText: formatTileNumber(data.temperature, formats.temperature, locale),
        unitText: '',
        unitScale: 1,
        color: textColor,
        gauge: {
            value: data.temperature,
            min: gauge.min,
            max: gauge.max,
            ...(look.stateIcon && stateColor ? { icon: look.stateIcon } : {}),
            iconColor: stateColor ?? textColor,
            status: look.modeName,
            ...(keys.length > 0 ? { secondaryText: `${setpointText}${unit}` } : {}),
            secondaryColor: textColor,
            // The set point is the second value, on the scale where the style shows one (QG-4).
            style: gaugeStyle,
            secondaryValue: setpoints[0] ?? null,
            marksSecond: marksSetpoints,
            ...(hasBoth ? {
                secondaryMarkColor: SETPOINT_COLORS.setpoint,
                more: [{ value: setpoints[1] ?? null, min: gauge.min, max: gauge.max, markColor: SETPOINT_COLORS.cooling }],
                marksMore: marksSetpoints,
            } : {}),
            locale,
            ...gaugeLookOf(gauge),
        },
    };
}

/** The set points the picker offers: from `min` to `max` in steps of `step`. */
export interface SetpointRange {
    readonly min: number;
    readonly max: number;
    readonly step: number;
}

/** What the legacy picker offered (`ThermostatTile.Tap`): 15 to 30 in steps of 0.5 (TP-3). */
export const DEFAULT_SETPOINT_RANGE: SetpointRange = { min: 15, max: 30, step: 0.5 };

/** The same in Fahrenheit, in whole degrees (mine). */
const FAHRENHEIT_RANGE: SetpointRange = { min: 59, max: 86, step: 1 };

/** A tile's own limits and step (TV-13), and the unit it shows its set points in. */
export interface OwnRange {
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly step?: number | undefined;
    readonly unit?: string | undefined;
}

/** The one `pick` takes of two limits where both are given, else the one that is. */
const tighter = (pick: (...values: number[]) => number, a: number | undefined, b: number | undefined) : number | undefined => (a !== undefined && b !== undefined ? pick(a, b) : (a ?? b));

/**
 * The picker's range from the set-point command's argument (TH-3) and the tile's own limits (TV-13):
 * the narrower where both give one; the legacy range where neither does, or its Fahrenheit
 * counterpart for °F. The tile's step comes before the command's.
 */
export function setpointRange(argument: CommandArgument | undefined, own: OwnRange = {}) : SetpointRange {
    const fallback = (argument?.unit ?? own.unit)?.trim() === '°F' ? FAHRENHEIT_RANGE : DEFAULT_SETPOINT_RANGE;
    const step = [own.step, argument?.step].find((each) => each !== undefined && each > 0) ?? fallback.step;
    const lowest = tighter(Math.max, own.min, argument?.min);
    const highest = tighter(Math.min, own.max, argument?.max);

    if (lowest !== undefined && highest !== undefined && lowest >= highest) {
        // Limits that leave nothing: the device's alone, else the usual range.
        return own.min !== undefined || own.max !== undefined ? setpointRange(argument, { step: own.step, unit: own.unit }) : fallback;
    }

    // A limit given beyond the usual range moves its other end along.
    const width = fallback.max - fallback.min;
    const min = lowest ?? (highest !== undefined && highest <= fallback.min ? highest - width : fallback.min);
    const max = highest ?? (min >= fallback.max ? min + width : fallback.max);

    return { min, max, step };
}

const hundredths = (value: number) : number => Math.round(value * 100) / 100;

/**
 * The range of each of two set points while both are shown (TV-11): the heating one stops a step
 * below the cooling one, and the cooling one a step above the heating one, within their own limits.
 */
export function apartRanges(ranges: Readonly<Record<SetpointKey, SetpointRange>>, values: Readonly<Record<SetpointKey, number>>) : Record<SetpointKey, SetpointRange> {
    const { setpoint, cooling } = ranges;

    return {
        setpoint: { ...setpoint, max: Math.max(setpoint.min, Math.min(setpoint.max, hundredths(values.cooling - setpoint.step))) },
        cooling: { ...cooling, min: Math.min(cooling.max, Math.max(cooling.min, hundredths(values.setpoint + cooling.step))) },
    };
}

/**
 * The order to send two changed set points in (TV-12), from the cooling one's change: first when it
 * goes up, last when it goes down, so that a device that keeps them apart never sees them cross.
 */
export function sendingOrder(before: number | null, after: number | undefined) : readonly SetpointKey[] {
    return after !== undefined && before !== null && after > before ? ['cooling', 'setpoint'] : ['setpoint', 'cooling'];
}

/** `value` moved by `steps` steps, on a step and within the range. */
export function stepSetpoint(value: number, steps: number, range: SetpointRange = DEFAULT_SETPOINT_RANGE) : number {
    // Rounded to hundredths, so that steps of 0.1 do not add up to 21.299999.
    const stepped = Math.round((Math.round(value / range.step + steps) * range.step) * 100) / 100;

    return Math.min(range.max, Math.max(range.min, stepped));
}

/** Where the picker starts: the set point on its nearest step; without one the temperature's; else 20. */
export function startingSetpoint(setpoint: number | null, temperature: number | null, range: SetpointRange = DEFAULT_SETPOINT_RANGE) : number {
    return stepSetpoint(setpoint ?? temperature ?? 20, 0, range);
}

import type { Reading } from './driver.ts';
import { selectReadings } from './readings.ts';
import type { Role } from './roles.ts';

/**
 * What a driver says about its data sources, for the editor's data selection (dashboard-editor
 * spec §6, design §6.1): the parameters a source takes (`sourceSchema` in the manifest), what can
 * be chosen for each (`Driver.choices`), what a source gives and the commands it takes
 * (`Driver.describeSource`), and a test of the configuration (`Driver.test`).
 */

/** The kinds of value a source gives (M-3), in the words tile slots use too (M-4). */
/**
 * `forecast`: a `WeatherForecast` (`weather.ts`), for the forecast tile. `radar`: a place's radar,
 * `RadarFrames` (`radar.ts`), for the radar tile. `image`: a still picture,
 * its address as a text (image-tile.md IM-2), for the image tile. `video`: a camera's live stream,
 * its address as a text (an HLS playlist, video-hls.md VH-1), for the video tile. A role (`light`, `thermostat`):
 * the device whole, as its role's record (`roles.ts`, device-roles.md DR-2).
 */
export type ValueKind = 'number' | 'onOff' | 'level' | 'text' | 'history' | 'record' | 'forecast' | 'radar' | 'image' | 'video' | Role;

export interface ValueInfo {
    readonly kind: ValueKind;
    /** For a number or a history: `W`, `kWh`, `°C`, `%`… */
    readonly unit?: string;
    /** For a number: how many decimals the system shows it with, where it says (driver-setup DS-9). */
    readonly decimals?: number;
}

export interface CommandArgument {
    readonly kind: 'number' | 'text';
    /** What it is called, where "Value" does not say it (an MQTT message). */
    readonly label?: string;
    /** The command also works without it (an MQTT message). */
    readonly isOptional?: boolean;
    readonly unit?: string;
    readonly min?: number;
    readonly max?: number;
    /** What it goes up and down by, where the device says (a set point by 0.5, DR-3). */
    readonly step?: number;
    /** The values it takes, where it is one of a list (a charger's mode): the editor offers them to pick. */
    readonly values?: readonly CommandValue[];
}

/** One value of a command's argument, with how the editor names it. */
export interface CommandValue {
    readonly value: string | number;
    readonly label?: string;
}

export interface CommandInfo {
    /** What `Driver.command` takes: `on`, `setLevel`, `set_setpoint`. */
    readonly name: string;
    /** In words, if the name does not say it. */
    readonly label?: string;
    readonly argument?: CommandArgument;
}

/**
 * A driver whose system has flows (automations a tap can start) says so with a listed `flow` in its
 * `sourceSchema`, marked `"x-for": "starting"`: a source `{ flow: <id> }` has nothing to read and
 * takes one command, `start`. The editor offers these as "Start a flow" (tiles spec TA-10).
 */
export const FLOW_PARAMETER = 'flow';
export const START_COMMAND = 'start';

export interface SourceDescription {
    /** Undefined when the driver cannot tell (yet): the source gives something, of unknown kind. */
    readonly gives?: ValueInfo;
    /** What it reads, in words, where the driver knows: "Sensor Voltage", "Living room Temperature" (driver-setup DS-10). */
    readonly label?: string;
    readonly commands: readonly CommandInfo[];
}

/** One value a parameter can take (M-2), with what helps the user pick it (T-11). */
export interface Choice {
    /** What goes in the source's options. */
    readonly value: string;
    readonly label: string;
    /** A device's kind and room; an attribute's current value and unit. */
    readonly detail?: string;
    readonly gives?: ValueInfo;
    /**
     * The kinds of value this choice leads to, a step further (a device's attributes): so that the
     * editor can offer first what fits a tile (T-10), such as devices that switch for a light.
     */
    readonly offers?: readonly ValueKind[];
    /**
     * A value about the device itself rather than what it is for (its Wi-Fi signal, its uptime): a
     * setup flow lists it last and does not tick it (esphome-driver EH-10).
     */
    readonly isDiagnostic?: true;
}

/**
 * What a connection's test found. `config`: values the test obtained for the connection's
 * configuration, which the app fills in (a key the system gave when paired, hue-driver spec HU-3).
 * A failure may say what the user can do about it, so that a setup flow need not read `reason`
 * (driver-setup spec DS-4): `waiting`, not yet: the user still has to do something, such as press
 * a link button, and the same test may pass soon; `needsPairing`, the system no longer knows the
 * connection's key, and pairing again would fix it. A success may say `canSetKey`: the system
 * works without a key, but takes one if given, which a setup flow can offer (esphome-driver QE-6).
 */
export type TestResult =
    | { readonly ok: true; readonly detail: string; readonly config?: Readonly<Record<string, string>>; readonly canSetKey?: true }
    | { readonly ok: false; readonly reason: string; readonly waiting?: true; readonly needsPairing?: true };

/** A source's options as the editor builds them, without the `id` a dashboard gives each. */
export type SourceOptions = Readonly<Record<string, unknown>>;

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value as a short text for a choice's detail: numbers rounded, long texts cut. */
export function describeValue(value: unknown, unit?: string) : string {
    if (value === null || value === undefined) {
        return 'no value now';
    }
    if (typeof value === 'number') {
        const rounded = Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);

        return unit ? `${rounded} ${unit}` : rounded;
    }
    if (typeof value === 'boolean') {
        return value ? 'on' : 'off';
    }

    const text = typeof value === 'string' ? value : JSON.stringify(value);

    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/** What a single value is: on and off for a switch's words, a number, a text or a record. */
export function kindOfValue(value: unknown, unit?: string) : ValueInfo | undefined {
    if (value === null || value === undefined) {
        return undefined;
    }
    if (typeof value === 'boolean' || value === 'on' || value === 'off') {
        return { kind: 'onOff' };
    }
    if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))) {
        return unit ? { kind: 'number', unit } : { kind: 'number' };
    }
    if (isRecord(value)) {
        return { kind: 'record' };
    }

    return { kind: 'text' };
}

/** How a driver's readings are tagged and what units its attributes have, for the helpers below. */
export interface ReadingsShape {
    /** The tag that tells readings apart (`device`), if they have one. */
    readonly tag?: string;
    /** Labels for the tag's values (`water_heater`: "Water heater"). */
    readonly tagLabels?: Readonly<Record<string, string>>;
    /** Units of attributes (`power`: `W`). */
    readonly units?: Readonly<Record<string, string>>;
    /** Attributes not offered (raw fields a nicer one stands for). */
    readonly hidden?: ReadonlySet<string>;
    /** What the tag's values are, read whole (`thermostat`: a thermostat, device-roles.md DR-2). */
    readonly roles?: Readonly<Record<string, Role>>;
}

/**
 * The choices of a polled driver's source, from its current readings: the tag's values (the
 * `tagValue` parameter), then the attributes of the reading chosen (`attribute`), with their
 * current values.
 */
export function choicesFromReadings(readings: readonly Reading[], parameter: string, chosen: SourceOptions, shape: ReadingsShape) : Choice[] {
    if (parameter === 'tagValue' && shape.tag !== undefined) {
        const tag = shape.tag;
        const values = [...new Set(readings.map((reading) => reading.tags?.[tag]).filter((value): value is string => value !== undefined))];

        return values.map((value) => {
            const role = shape.roles?.[value];
            const offers = offersOf(readings.filter((reading) => reading.tags?.[tag] === value).map((reading) => reading.value), shape).map((kind) => (kind === 'record' && role ? role : kind));

            return { value, label: shape.tagLabels?.[value] ?? value, ...(offers.length > 0 ? { offers } : {}) };
        });
    }
    if (parameter !== 'attribute') {
        return [];
    }

    const selection = shape.tag !== undefined && chosen.tagValue !== undefined ? { id: '', tag: shape.tag, tagValue: chosen.tagValue } : { id: '' };
    const choices: Choice[] = [];
    const seen = new Set<string>();
    for (const reading of selectReadings(readings, selection)) {
        if (!isRecord(reading.value)) {
            continue;
        }

        for (const [name, value] of Object.entries(reading.value)) {
            if (seen.has(name) || shape.hidden?.has(name) || isRecord(value) || Array.isArray(value)) {
                continue;
            }

            seen.add(name);
            const unit = shape.units?.[name];
            const gives = kindOfValue(value, unit);
            choices.push({ value: name, label: name, detail: describeValue(value, unit), ...(gives ? { gives } : {}) });
        }
    }

    return choices;
}

/** The kinds of value the records in `values` hold (their attributes), each once. */
export function offersOf(values: readonly unknown[], shape: ReadingsShape = {}) : ValueKind[] {
    const kinds = new Set<ValueKind>();
    for (const value of values) {
        if (!isRecord(value)) {
            continue;
        }

        kinds.add('record');
        for (const [name, attribute] of Object.entries(value)) {
            const kind = shape.hidden?.has(name) || Array.isArray(attribute) ? undefined : kindOfValue(attribute)?.kind;
            if (kind && kind !== 'record') {
                kinds.add(kind);
            }
        }
    }

    return [...kinds];
}

/** What a polled driver's source gives, from its current readings. */
export function describeFromReadings(readings: readonly Reading[], options: SourceOptions, shape: ReadingsShape) : ValueInfo | undefined {
    const selected = selectReadings(readings, { id: '', ...options });
    const attribute = typeof options.attribute === 'string' ? options.attribute : undefined;
    const role = attribute === undefined && typeof options.tagValue === 'string' ? shape.roles?.[options.tagValue] : undefined;
    if (role && isRecord(selected[0]?.value)) {
        return { kind: role };
    }

    return kindOfValue(selected[0]?.value, attribute ? shape.units?.[attribute] : undefined);
}

import { z } from 'zod';
import { ExpressionError, compile } from '@tilez/layout';

// The building blocks of the dashboard schema that tile types share: names, colors, number
// formats, transforms, and the marks the editor reads from an option (its title, description and
// hint, and whether it names one of the tile's data sources). How to change the schema:
// docs/dashboard-schema.md.

/** Names of connections and data sources: letters, digits, `_` and `-`. */
export const NameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, _ and - only, at most 64');

/** A color as the legacy `CasaColor` accepted it: `#rgb`, `#rrggbb` or `#aarrggbb`. */
export const ColorSchema = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'a color like #ffcc00');

/** A .NET custom numeric format as the legacy app used them (`0`, `0.0`, `0.##`, `#,##0`). */
export const NumberFormatSchema = z.string().regex(/^[#0,]*0(?:\.[0#]+)?$/, 'choose one from the list');

/** A named gradient (`red-green`, `blue-yellow-red`, …) or a list of colors. */
export const ColorsSchema = z.union([z.string().regex(/^[a-z]+(?:-[a-z]+)+$/), z.array(ColorSchema).min(2)]);

/**
 * The name a tile's short `dataSource` takes, and what `options.source` means when it is left out.
 * Most tiles read one source; they need neither a name nor a reference for it.
 */
export const PRIMARY_SOURCE = 'primary';

/** A reference to one of the tile's data sources; `primary` when left out. */
export const SourceRefSchema = NameSchema.default(PRIMARY_SOURCE);

/**
 * What a slot needs from its data (dashboard-editor spec M-4, T-10), in the kinds of value drivers
 * say they give (`@tilez/driver-sdk`'s `ValueKind`): the editor offers first what fits. `commands`:
 * the slot sends commands, so what matters is what the device takes, not what it gives. `sends`: it
 * shows a value and sends commands too (a switch), so that the editor asks what each needs.
 */
export interface SlotNeeds {
    readonly gives: readonly ('number' | 'onOff' | 'level' | 'text' | 'history' | 'record' | 'forecast' | 'radar' | 'image' | 'video' | 'light' | 'thermostat')[];
    readonly commands?: boolean;
    readonly sends?: boolean;
    /** With `commands`: what it sends is a value the tile sets, so the editor also asks how it is sent (thermostat-tile.md TV-14). */
    readonly sets?: boolean;
    /** The slot names a flow that a tap starts, not a device (tiles spec TA-10): only connections with flows, and only their flows. */
    readonly starts?: boolean;
    /** How the editor names the slot: "Data source", "Light". */
    readonly label: string;
    /** What an optional slot left empty means, for the editor: "The value's" (a sparkline's source). */
    readonly whenUnset?: string;
}

/** A hint for the editor's form, where a text needs more than a text field (spec §5.7). */
export type Hint = 'icon' | 'color' | 'colors' | 'number-format' | 'transform' | 'condition' | 'tile-style' | 'command' | 'command-argument' | 'mode-command' | 'command-name' | 'thermostat-modes' | 'table-rows' | 'gauge-colors';

/** What the editor shows for an option: a title, what it is for, and a hint (zod's `meta`, which replaces, so all at once). */
export function about(title: string, description?: string, hint?: Hint) : Record<string, unknown> {
    return { title, ...(description ? { description } : {}), ...(hint ? { 'x-hint': hint } : {}) };
}

/**
 * Marks an option that belongs to the device a tile reads, where nothing else says so (tile-styles.md
 * TY-2): a status state's `send`, which is a command's argument. A style never sets it. Data
 * sources' names (`sourceOf`), commands and their arguments (their hints) and credentials
 * (`secret`) need no mark.
 */
export const BOUND = { 'x-bound': true } as const;

/**
 * Marks a text that may run long (long-text.md LT-2, issue #42): the editor writes it in a screen of
 * its own, in several lines; `code` (a query, an expression) in a fixed-width font.
 */
export const longText = (kind: 'text' | 'code' = 'text') : { readonly 'x-long': 'text' | 'code' } => ({ 'x-long': kind });

/** The hints of options that are commands or what they send: a style never sets them (TY-2). */
const COMMAND_HINTS: ReadonlySet<string> = new Set<Hint>(['command', 'command-argument', 'mode-command', 'command-name']);

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether an option's JSON Schema holds what a style never sets (tile-styles.md TY-2): the name of
 * one of the tile's data sources, a command or what it sends, or a credential; here or in anything
 * it holds (a list's items, a union's variants, an object's fields).
 */
export function isBoundSchema(schema: unknown) : boolean {
    if (!isRecord(schema)) {
        return false;
    }

    if (isRecord(schema.slot) || schema.secret === true || schema['x-bound'] === true || COMMAND_HINTS.has(String(schema['x-hint']))) {
        return true;
    }

    const inner = [
        ...Object.values(isRecord(schema.properties) ? schema.properties : {}),
        ...(Array.isArray(schema.anyOf) ? schema.anyOf : []),
        ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
        schema.items,
        schema.additionalProperties,
    ];

    return inner.some((each) => isBoundSchema(each));
}

/**
 * Marks an optional part of a tile, such as a value tile's gauge, that a style may add or take
 * away (tile-styles.md TY-2). A part a style adds starts as `start`; a style may give those keys
 * itself (a gauge's range).
 */
export const part = (start: Record<string, unknown>) : { readonly 'x-part': Record<string, unknown> } => ({ 'x-part': start });

/**
 * Marks an optional group that the editor shows in a section of its own, with a switch and its fields
 * right there (thermostat-tile.md TV-15): a thermostat's mode. Unlike a `part`, a style cannot add it.
 */
export const SECTION = { 'x-section': true } as const;

/**
 * Marks an option as one of its tile type's essentials (editor-usability.md EU-1 to EU-3): the
 * editor shows it first, and the others behind More options. Its metadata is kept: `meta` replaces.
 */
export function essential<T extends z.ZodType>(schema: T) : T {
    return schema.meta({ ...schema.meta(), 'x-essential': true }) as T;
}

/** An option that names one of the tile's sources (a slot, T-5), with what it needs. */
export function sourceOf<T extends z.ZodType>(schema: T, needs: SlotNeeds, description?: string) : T {
    return schema.meta({ ...about(needs.label, description), slot: needs });
}

export const icon = (title: string, fallback: string) => z.string().default(fallback).meta(about(title, 'by its name in the icon set', 'icon'));
/**
 * Marks a text field that offers values to pick (number-fields.md NF-4, NF-6; issue #44): a list the
 * app knows by name, or the values themselves. "Other…" still takes one of one's own (NF-5).
 */
/** The values a text option offers to pick: a list the app knows by name (with an example where it has one), or these. */
export type SuggestionList = 'unit' | 'number-format' | 'time-zone' | 'date-format' | 'time-format' | readonly string[];

export const suggest = (list: SuggestionList) : { readonly 'x-suggest': SuggestionList } => ({ 'x-suggest': list });

/**
 * Settings passed on as they are, any object, which the editor shows as JSON to edit (`x-json`): a
 * graph's Chart.js options (graph-tile.md GR-13). Optional; the editor hands over what is not an
 * object yet as its text, which this refuses, saying so.
 */
export const jsonObject = (title: string, description: string) =>
    z
        .record(z.string(), z.unknown(), { error: 'not valid JSON: an object, such as { "key": "value" }' })
        .optional()
        .meta({ ...about(title, description), 'x-json': true });

export const numberFormat = (fallback: string) => NumberFormatSchema.default(fallback).meta({ ...about('Number format', 'How the number is written, such as 1,234.5 or 21.4.', 'number-format'), ...suggest('number-format') });

/**
 * An arithmetic expression on the source's value, as the legacy `transform`: `value/1000`,
 * `round(value*10)/10`, `ftoc(value)`. The constraint layout's expression language
 * (`@tilez/layout`): numbers, `+ - * / %`, parentheses and functions such as `min`, `round`,
 * `ftoc`; the one name is `value`. No code runs. Converting units is done here, not by the unit,
 * which is only text (tiles spec TU-1 to TU-3).
 */
export const TransformSchema = z.string().superRefine((source, context) => {
    try {
        if (typeof compile(source).evaluate({ value: 1 }) !== 'number') {
            context.addIssue({ code: 'custom', message: 'use only "value" in it, such as value/1000' });
        }
    } catch (error) {
        context.addIssue({ code: 'custom', message: error instanceof ExpressionError ? error.message : String(error) });
    }
});

/**
 * A condition on the value (dashboard-editor spec §5.10 SR-4): the transform's language with
 * comparisons and `and`, `or`, `not`, such as `value > 10` or `value >= 5 and value < 10`. It holds
 * when it gives a number that is not 0; the one name is `value`.
 */
export const ConditionSchema = z.string().min(1).superRefine((source, context) => {
    try {
        if (typeof compile(source).evaluate({ value: 1 }) !== 'number') {
            context.addIssue({ code: 'custom', message: 'use only "value" in it, such as value > 10' });
        }
    } catch (error) {
        context.addIssue({ code: 'custom', message: error instanceof ExpressionError ? error.message : String(error) });
    }
});

export const transform = () => TransformSchema.optional().meta({ ...about('Adjust the value', 'A calculation, such as value/1000 to show W as kW, or ftoc(value) to show °F as °C.', 'transform'), ...longText('code') });

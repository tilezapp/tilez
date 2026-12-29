import { FLOW_PARAMETER, START_COMMAND, activeAlternative, readForm, valueAt, type CommandInfo, type Form, type FormField, type FormPath, type ValueInfo } from '@tilez/driver-sdk';
import { PRIMARY_SOURCE, TAP_SOURCE, TILE_OPTIONS_SCHEMAS, ThermostatByValuesSchema, TileTapSchema, commandTapJsonSchema, sourcesNamed, tileOptionsJsonSchema, tileSlots, type DataSource, type ScreenTile } from '@tilez/model';
import { filledBySource, titleFromSource, valueTileOptions } from '../drivers/setup/value_tiles.ts';
import { innermostIssue, type SchemaIssue } from './schema_issues.ts';
import { THROUGH, commandFilledBySource } from './thermostat_fill.ts';
import { catalogEntry } from './tile_catalog.ts';

// A tile dialog's forms as state (dashboard-editor spec §5.7, tiles spec TA-6): the options as the
// form has them, the sources chosen for them, and the tap; and each change of them, written to the
// tile as it is when the change comes. They are part of edit mode's state (`editor_state.ts`), so a
// change of a form and of its tile are one step, and what comes late (what a driver says of a source
// just chosen) applies to the options as they are by then.

/** A tile with options: every type but the group. */
export type OptionsTile = Exclude<ScreenTile, { type: 'group' }>;

export interface OptionsFormState {
    /** The options as the form has them: what was set, finished or not. */
    readonly value: Readonly<Record<string, unknown>>;
    /** The sources chosen for the options, by name; the tile gets those its options name. */
    readonly chosen: Readonly<Record<string, DataSource>>;
    /** Each name the options named while the dialog was open: a source they no longer name goes, one they never named stays. */
    readonly named: ReadonlySet<string>;
    /** What each source filled beside its slot (driver-setup DS-9), by the source's name: a later source may change it, never what was set by hand. */
    readonly filled: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    /** A new tile's title from its first source (DS-10), given with the next options that are valid. */
    readonly pendingTitle: string | undefined;
    /** The title a source gave the tile, which a later one may change while the user has not. */
    readonly namedBefore: string | undefined;
    /** Why the options are not finished, in words; the tile keeps the last ones that were. */
    readonly problem: string | undefined;
}

export interface TapFormState {
    /** The tap as its form has it: none, a screen, a command, or a flow still to be chosen (`{ kind: 'flow' }`; a chosen one is a command). */
    readonly value: Readonly<Record<string, unknown>> | undefined;
    /** The tap's own data source, which its command goes to. */
    readonly own: { readonly name: string; readonly source: DataSource } | undefined;
    /** The names of the sources the tap had or made: they go with it, unless the options name them too. */
    readonly sources: ReadonlySet<string>;
    readonly problem: string | undefined;
}

export interface TileForms {
    readonly options: OptionsFormState;
    readonly tap: TapFormState;
    /** How often the forms started afresh (the tile's JSON applied, a style picked): it keys their rows. */
    readonly starts: number;
}

export type TapKind = 'none' | 'screen' | 'command' | 'flow';

/** What a slot's driver says of the slot's new source, once it says it. */
export interface SourceDescribed {
    /** The slot's path in the options, its field's name last. */
    readonly path: FormPath;
    /** The form the slot is in, which says what beside the slot a source may fill. */
    readonly form: Form;
    /** The source's name, which the slot holds. */
    readonly name: string;
    readonly gives: ValueInfo | undefined;
    /** The commands it takes; undefined where the driver cannot say. */
    readonly commands?: readonly CommandInfo[] | undefined;
    /** What the slot's source before it gives: counted as filled by it, for a tile saved before. */
    readonly earlierGives: ValueInfo | undefined;
    /** What the source is called, which names a new tile. */
    readonly label: string | undefined;
}

export type TileFormsAction =
    // The options as the form has them now; written to the tile where they are valid.
    | { readonly kind: 'options'; readonly value: Readonly<Record<string, unknown>> }
    // A slot's source kept under its name, for the next write of the options.
    | { readonly kind: 'source'; readonly name: string; readonly source: DataSource }
    // The options written again: a slot's source changed under the same name.
    | { readonly kind: 'commit' }
    | { readonly kind: 'described'; readonly described: SourceDescribed }
    | { readonly kind: 'tap'; readonly value: Readonly<Record<string, unknown>> | undefined }
    | { readonly kind: 'tapKind'; readonly tapKind: TapKind }
    | { readonly kind: 'tapSource'; readonly name: string; readonly source: DataSource }
    | { readonly kind: 'tapCommit' }
    // The flow a tap starts (tiles.md TA-10), an action tile's too.
    | { readonly kind: 'tapFlow'; readonly source: DataSource }
    // An action tile's tap (tiles.md TA-9): its own command, or a screen, which takes the command and its device away.
    | { readonly kind: 'actionTap'; readonly tapKind: ActionTapKind };

/** What a tap on an action tile does (tiles.md TA-9). */
export type ActionTapKind = 'command' | 'screen' | 'flow';

/** Whether a command to this source starts a flow (TA-10). */
const isFlowStart = (command: unknown, source: DataSource | undefined) : boolean => command === START_COMMAND && typeof source?.params[FLOW_PARAMETER] === 'string';

/** What the tap's forms have a tap do. */
export function tapKindOf({ value, own }: TapFormState) : TapKind {
    if (value?.kind === 'command') {
        return isFlowStart(value.command, own?.source) ? 'flow' : 'command';
    }

    return value?.kind === 'screen' || value?.kind === 'flow' ? value.kind : 'none';
}

/** The data source of an action tile's command, by its name in the options. */
const actionSourceName = (options: OptionsFormState) : string => (typeof options.value.source === 'string' ? options.value.source : PRIMARY_SOURCE);

/** What an action tile's forms have a tap do: its command is its options', a screen its tap's. */
export function actionTapKindOf(forms: TileForms) : ActionTapKind {
    const { options, tap } = forms;

    if (tap.value?.kind === 'screen' || tap.value?.kind === 'flow') {
        return tap.value.kind;
    }

    return isFlowStart(options.value.command, options.chosen[actionSourceName(options)]) ? 'flow' : 'command';
}

/** What an action tile that sends a command still needs (tiles.md TA-9), in words: where the command goes, then which it is. */
export function actionProblemOf(forms: TileForms) : string | undefined {
    const { options } = forms;

    if (actionTapKindOf(forms) !== 'command') {
        return undefined;
    }
    if (options.chosen[actionSourceName(options)] === undefined) {
        return 'Data source is not set';
    }

    return typeof options.value.command === 'string' ? undefined : 'Command is not chosen';
}

/** The data source that names the flow a tap starts, with its name; none while it is still to be chosen. */
export function flowSourceOf(type: OptionsTile['type'], forms: TileForms) : TapFormState['own'] {
    if (type !== 'action') {
        return tapKindOf(forms.tap) === 'flow' ? forms.tap.own : undefined;
    }

    const name = actionSourceName(forms.options);
    const source = actionTapKindOf(forms) === 'flow' && forms.tap.value === undefined ? forms.options.chosen[name] : undefined;

    return source ? { name, source } : undefined;
}

const optionsForms = new Map<OptionsTile['type'], Form>();

/**
 * A value tile's first essential, the editor's own (editor-usability.md EU-5): Decimals, over its
 * number format. Its row writes that; the file has no key of it. It shows the number format in
 * full (`x-shows`), so it alone marks it.
 */
const DECIMALS_FIELDS = readForm({
    type: 'object',
    properties: {
        decimals: { type: 'string', title: 'Decimals', 'x-essential': true, 'x-hint': 'decimals', 'x-shows': 'numberFormat' },
    },
}).fields;

/** A value tile's form with Decimals before its unit (EU-3). */
function withDecimals(form: Form) : Form {
    return { ...form, fields: form.fields.flatMap((field) => (field.name === 'unit' ? [...DECIMALS_FIELDS, field] : [field])) };
}

/** A tile type's options as a form (§5.7), read once. */
export function optionsFormOf(type: OptionsTile['type']) : Form {
    let form = optionsForms.get(type);

    if (!form) {
        const read = readForm(tileOptionsJsonSchema(type));

        form = type === 'value' ? withDecimals(read) : read;
        optionsForms.set(type, form);
    }

    return form;
}

/** The fields that ask for a sparkline's history, shown where it comes from the hub. */
const HISTORY_FIELDS: ReadonlySet<string> = new Set(['period', 'grouping', 'func']);

/** A value tile's form whose trend has the fields for a history from its own connection too (tiles.md SP-14). */
function withTrendHistory(form: Form) : Form {
    const always = ({ showWhen: _showWhen, ...field }: FormField) : FormField => field as FormField;
    const fields = form.fields.map((field) => (field.name === 'sparkline' && field.kind === 'group'
        ? { ...field, form: { ...field.form, fields: field.form.fields.map((each) => (HISTORY_FIELDS.has(each.name) ? always(each) : each)) } }
        : field));

    return { ...form, fields };
}

/** A thermostat's form where it has a cooling set point: the other one is for heating then (thermostat-tile.md TV-15). */
function withHeatingSetpoint(form: Form) : Form {
    const title = 'Heating set point';
    const renamed = (field: FormField) : FormField => (field.name === 'setpoint' && field.kind === 'group'
        ? { ...field, title, form: { ...field.form, fields: field.form.fields.map((each) => (each.name === 'source' ? { ...each, title } : each)) } }
        : field);

    return { ...form, alternatives: (form.alternatives ?? []).map((way) => ({ ...way, form: { ...way.form, fields: way.form.fields.map(renamed) } })) };
}

/**
 * The options' form as the forms have the tile: an action tile that goes to a screen or starts a flow
 * shows its icon only (tiles.md TA-9, TA-10); a trend whose history the app asks for, how it is asked.
 */
export function optionsFormFor(type: OptionsTile['type'], forms: TileForms, hasOwnHistory = false) : Form {
    const form = optionsFormOf(type);

    if (type === 'value' && hasOwnHistory) {
        return withTrendHistory(form);
    }
    if (type === 'thermostat' && forms.options.value.cooling !== undefined) {
        return withHeatingSetpoint(form);
    }

    return type === 'action' && actionTapKindOf(forms) !== 'command' ? { ...form, fields: form.fields.filter((field) => field.name === 'icon') } : form;
}

let tapForm: Form | undefined;

/** A tap's command as a form (TA-6), read once. */
export function tapFormOf() : Form {
    tapForm ??= readForm(commandTapJsonSchema());

    return tapForm;
}

/**
 * The slot a new tile's dialog opens at once (the wizard), by its path: a list's slots wait for an
 * item, and one that may stay empty (a text tile's reading, `whenUnset`) is not asked for. Of a
 * tile with ways to set it up, the slot of the one picked (`way`).
 */
export function firstSlotOf(type: OptionsTile['type'], way?: number) : string | undefined {
    const picked = way === undefined ? undefined : optionsFormOf(type).alternatives?.[way];
    const isAsked = (name: string | number | undefined) : boolean => picked === undefined || picked.form.fields.some((field) => field.name === name);

    return tileSlots(type).find((slot) => slot.whenUnset === undefined && isAsked(slot.path[0]))?.path.join('/');
}

/**
 * A name for a new source of the slot at `path` (§5.7): `primary` for the tile's own `source`, else
 * the nearest option's name (`series`, `pv`, `temperature`, `cell` in a table; `mode-through` for
 * the one a mode is set through), with a number when it is taken.
 */
export function newSourceName(path: FormPath, taken: ReadonlySet<string>) : string {
    const names = path.filter((key): key is string => typeof key === 'string');
    const nearest = [...names].reverse().find((key) => key !== 'source');
    const base = nearest === undefined ? PRIMARY_SOURCE : nearest === 'rows' ? 'cell' : nearest === THROUGH ? names.slice(-2).join('-') : nearest;

    if (!taken.has(base)) {
        return base;
    }

    let number = 2;

    while (taken.has(`${base}-${number}`)) {
        number++;
    }

    return `${base}-${number}`;
}

/** The data source a tile's tap sends its command to, with its name. */
function tapSourceOf(tile: OptionsTile) : TapFormState['own'] {
    const name = tile.tap?.kind === 'command' ? tile.tap.source : undefined;
    const source = name === undefined ? undefined : tile.dataSources[name];

    return name !== undefined && source ? { name, source } : undefined;
}

/** The forms of a tile as it is: when its dialog opens, and when they start afresh. */
export function tileFormsOf(tile: ScreenTile, starts = 0) : TileForms {
    const optionsTile = tile.type === 'group' ? undefined : tile;
    const own = optionsTile ? tapSourceOf(optionsTile) : undefined;

    return {
        options: {
            value: { ...optionsTile?.options },
            chosen: { ...optionsTile?.dataSources },
            named: optionsTile ? sourcesNamed(optionsTile.type, optionsTile.options) : new Set(),
            filled: {},
            pendingTitle: undefined,
            namedBefore: undefined,
            problem: undefined,
        },
        tap: { value: optionsTile?.tap ? { ...optionsTile.tap } : undefined, own, sources: new Set(own ? [own.name] : []), problem: undefined },
        starts,
    };
}

/**
 * The sources as the options' rows show them: the tile's own, and while its options are not complete
 * those chosen in the dialog over them, which the tile does not have yet (a thermostat's temperature
 * before its set point).
 */
export function shownSourcesOf(tile: OptionsTile, forms: TileForms) : Readonly<Record<string, DataSource>> {
    return forms.options.problem === undefined ? tile.dataSources : { ...tile.dataSources, ...forms.options.chosen };
}

/** A table's rows with a cell for each column: columns added or removed add or remove that cell (§5.7). */
function fitRowsToColumns(type: OptionsTile['type'], options: Readonly<Record<string, unknown>>) : Readonly<Record<string, unknown>> {
    if (type !== 'table' || !Array.isArray(options.columns) || !Array.isArray(options.rows)) {
        return options;
    }

    const count = options.columns.length;

    return { ...options, rows: (options.rows as unknown[][]).map((row) => Array.from({ length: count }, (_, index) => row[index] ?? '')) };
}

/** The title of the field at `path` in the form, for saying what is missing ("Series 1, Readings"). */
function titleAt(form: Form, path: readonly PropertyKey[]) : string {
    const parts: string[] = [];
    let fields: readonly FormField[] = [...form.fields, ...(form.alternatives ?? []).flatMap((alternative) => alternative.form.fields)];
    let itemTitle: string | undefined;

    for (const key of path) {
        if (typeof key === 'number') {
            parts.push(`${itemTitle ?? 'Item'} ${key + 1}`);
            continue;
        }

        const field = fields.find((each) => each.name === key);

        if (!field) {
            parts.push(String(key));
            break;
        }

        if (field.kind === 'list') {
            itemTitle = field.itemTitle;
            fields = [...field.item.fields, ...(field.item.alternatives ?? []).flatMap((alternative) => alternative.form.fields)];
        } else {
            parts.push(field.title);
            fields = field.kind === 'group' ? [...field.form.fields, ...(field.form.alternatives ?? []).flatMap((alternative) => alternative.form.fields)] : [];
        }
    }

    return parts.join(', ');
}

/**
 * What checks the options: the type's schema; for a thermostat of separate values its own, as the
 * union of both kinds tells what is wrong with the other one ("Unrecognized keys").
 */
const optionsSchemaFor = (type: OptionsTile['type'], value: Readonly<Record<string, unknown>>) =>
    (type === 'thermostat' && activeAlternative(optionsFormOf(type), value) === 1 ? ThermostatByValuesSchema : TILE_OPTIONS_SCHEMAS[type]);

/** What is wrong with the options, in words: where, and what. */
function describeProblem(form: Form, error: { readonly issues: readonly SchemaIssue[] }) : string {
    const first = error.issues[0];

    if (!first) {
        return 'a setting is not valid';
    }

    const issue = innermostIssue(first);
    const where = titleAt(form, issue.path);
    const what = /received undefined/.test(issue.message) ? 'is not set' : issue.message;

    return where ? (what === 'is not set' ? `${where} ${what}` : `${where}: ${what}`) : what;
}

const isRecord = (value: unknown) : value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` without the keys that say nothing (a command that no longer applies). */
const withoutUnset = (value: Readonly<Record<string, unknown>>) : Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined));

/** `value` with `inner` at `path`, through objects and lists. */
function withValueAt(value: unknown, path: FormPath, inner: unknown) : unknown {
    if (path.length === 0) {
        return inner;
    }

    const [key, ...rest] = path;

    if (typeof key === 'number') {
        const list = Array.isArray(value) ? [...(value as unknown[])] : [];
        list[key] = withValueAt(list[key], rest, inner);

        return list;
    }

    const object = isRecord(value) ? value : {};

    return { ...object, [key as string]: withValueAt(object[key as string], rest, inner) };
}

/**
 * The options written to the tile where they are valid, with the sources they name and a title
 * waiting for them; where they are not, the tile as it is, and the problem in words. A source the
 * options stopped naming goes; one the dialog never named (the tap's, TA-6) stays as the tile has it.
 */
function commitOptions(tile: OptionsTile, options: OptionsFormState) : { tile: OptionsTile; options: OptionsFormState } {
    const value = fitRowsToColumns(tile.type, options.value);
    const parsed = optionsSchemaFor(tile.type, value).safeParse(value);

    if (!parsed.success) {
        return { tile, options: { ...options, value, problem: describeProblem(optionsFormOf(tile.type), parsed.error) } };
    }

    const now = sourcesNamed(tile.type, parsed.data);
    const current = tile.dataSources;
    const dataSources: Record<string, DataSource> = {};

    for (const name of new Set([...Object.keys(current), ...Object.keys(options.chosen)])) {
        const source = now.has(name) ? (options.chosen[name] ?? current[name]) : options.named.has(name) ? undefined : current[name];

        if (source) {
            dataSources[name] = source;
        }
    }

    const title = options.pendingTitle;

    return {
        tile: { ...tile, ...(title === undefined ? {} : { label: title }), options: parsed.data, dataSources } as OptionsTile,
        options: { ...options, value, chosen: dataSources, named: new Set([...options.named, ...now]), pendingTitle: undefined, problem: undefined },
    };
}

/**
 * What a slot's new source gives, once its driver says it, filled beside the slot in the options as
 * they are now (DS-9): never what was set by hand. A new tile's first source names it (DS-10).
 */
function withDescribed(options: OptionsFormState, tile: OptionsTile, isNew: boolean, described: SourceDescribed) : OptionsFormState {
    const { path, form, name, gives, commands, earlierGives, label } = described;
    const scopePath = path.slice(0, -1);
    const fieldName = path[path.length - 1];
    const scope = valueAt(options.value, scopePath);
    const shown = isRecord(scope) ? scope : {};
    const filledBefore = { ...valueTileOptions(earlierGives), ...options.filled[name] };
    const filledValues = filledBySource(form, shown, gives, filledBefore);
    // A value set through another source has that one's command, whatever its own takes (TV-14).
    const isSetElsewhere = fieldName !== THROUGH && typeof shown[THROUGH] === 'string';
    const filledCommand = isSetElsewhere ? undefined : commandFilledBySource(form, shown, commands, filledBefore);
    const filled = filledValues || filledCommand ? { ...filledValues, ...filledCommand } : undefined;
    const namesTile = isNew && label !== undefined && firstSlotOf(tile.type) === path.join('/');
    const title = namesTile ? titleFromSource(tile.label, catalogEntry(tile.type).name, options.namedBefore, label) : undefined;

    if (!filled && title === undefined) {
        return options;
    }

    return {
        ...options,
        ...(filled && typeof fieldName === 'string'
            ? { value: withValueAt(options.value, scopePath, withoutUnset({ ...shown, [fieldName]: name, ...filled })) as Record<string, unknown>, filled: { ...options.filled, [name]: { ...filledBefore, ...filled } } }
            : {}),
        ...(title === undefined ? {} : { pendingTitle: title, namedBefore: title }),
    };
}

/**
 * The tap written to the tile, with its own source where it sends a command; while it is not
 * finished, the tile has none, and the problem says why. Sources the tap had or made go with it,
 * unless the options name them too.
 */
function commitTap(tile: OptionsTile, tap: TapFormState) : { tile: OptionsTile; tap: TapFormState } {
    const { value } = tap;
    const usedByOptions = sourcesNamed(tile.type, tile.options);
    const dataSources = Object.fromEntries(Object.entries(tile.dataSources).filter(([name]) => !tap.sources.has(name) || usedByOptions.has(name)));

    if (value?.kind === 'command' && tap.own) {
        dataSources[tap.own.name] = tap.own.source;
    }

    const { tap: _tap, ...rest } = tile;
    const parsed = value === undefined ? undefined : TileTapSchema.safeParse(value);
    const problem = parsed && !parsed.success ? `On a tap, ${value?.kind === 'screen' ? 'Screen is not chosen' : value?.kind === 'flow' ? 'Flow is not chosen' : describeProblem(tapFormOf(), parsed.error)}` : undefined;

    return { tile: { ...rest, dataSources, ...(parsed?.success ? { tap: parsed.data } : {}) } as OptionsTile, tap: { ...tap, problem } };
}

/** The forms and the tile after a change of the forms, made from the tile as it is when the change comes. */
export function tileFormsReducer(forms: TileForms, tile: OptionsTile, isNew: boolean, action: TileFormsAction) : { forms: TileForms; tile: OptionsTile } {
    const withOptions = (options: OptionsFormState) : { forms: TileForms; tile: OptionsTile } => {
        const committed = commitOptions(tile, options);

        return { forms: { ...forms, options: committed.options }, tile: committed.tile };
    };
    const withTap = (tap: TapFormState) : { forms: TileForms; tile: OptionsTile } => {
        const committed = commitTap(tile, tap);

        return { forms: { ...forms, tap: committed.tap }, tile: committed.tile };
    };

    switch (action.kind) {
        case 'options':
            return withOptions({ ...forms.options, value: action.value });

        case 'source':
            return { forms: { ...forms, options: { ...forms.options, chosen: { ...forms.options.chosen, [action.name]: action.source }, named: new Set([...forms.options.named, action.name]) } }, tile };

        case 'commit':
            return withOptions(forms.options);

        case 'described': {
            const options = withDescribed(forms.options, tile, isNew, action.described);

            return options === forms.options ? { forms, tile } : withOptions(options);
        }

        case 'tap':
            return withTap({ ...forms.tap, value: action.value });

        case 'tapKind': {
            if (action.tapKind === tapKindOf(forms.tap)) {
                return { forms, tile };
            }

            return withTap({ ...forms.tap, own: undefined, value: action.tapKind === 'none' ? undefined : { kind: action.tapKind } });
        }

        case 'tapSource':
            return { forms: { ...forms, tap: { ...forms.tap, own: { name: action.name, source: action.source }, sources: new Set([...forms.tap.sources, action.name]) } }, tile };

        case 'tapCommit':
            return withTap(forms.tap);

        case 'tapFlow':
            return tile.type === 'action' ? actionFlowChosen(forms, tile, action.source) : withTap(tapStarting(forms.tap, tile, action.source));

        case 'actionTap':
            return actionTapChanged(forms, tile, action.tapKind);
    }
}

/** The tap that starts the flow this source names (TA-10), as a command to a source of its own. */
function tapStarting(tap: TapFormState, tile: OptionsTile, source: DataSource) : TapFormState {
    const name = tap.own?.name ?? newSourceName([TAP_SOURCE], new Set(Object.keys(tile.dataSources)));

    return { ...tap, own: { name, source }, sources: new Set([...tap.sources, name]), value: { kind: 'command', source: name, command: START_COMMAND } };
}

/** An action tile's flow (TA-10): its command starts it. */
function actionFlowChosen(forms: TileForms, tile: OptionsTile, source: DataSource) : { forms: TileForms; tile: OptionsTile } {
    const { argument: _argument, ...value } = forms.options.value;
    const name = actionSourceName(forms.options);
    const withoutTap = commitTap(tile, { ...forms.tap, own: undefined, value: undefined });
    const options = commitOptions(withoutTap.tile, {
        ...forms.options,
        value: { ...value, source: name, command: START_COMMAND },
        chosen: { ...forms.options.chosen, [name]: source },
    });

    return { forms: { ...forms, options: options.options, tap: withoutTap.tap }, tile: options.tile };
}

/**
 * An action tile turned to a screen, a flow or a command (tiles.md TA-9, TA-10): its command, argument
 * and device go, with the device's data source, and what it does next waits to be chosen.
 */
function actionTapChanged(forms: TileForms, tile: OptionsTile, kind: ActionTapKind) : { forms: TileForms; tile: OptionsTile } {
    if (kind === actionTapKindOf(forms)) {
        return { forms, tile };
    }

    const { command: _command, argument: _argument, source: _source, ...rest } = forms.options.value;
    const device = actionSourceName(forms.options);
    // The options' `source` falls back to `primary`, which keeps naming the device: it is dropped by name.
    const withoutDevice = <T,>(sources: Readonly<Record<string, T>>) : Record<string, T> => Object.fromEntries(Object.entries(sources).filter(([name]) => name !== device));
    const options = commitOptions(tile, { ...forms.options, value: rest, chosen: withoutDevice(forms.options.chosen) });
    const turned = commitTap({ ...options.tile, dataSources: withoutDevice(options.tile.dataSources) } as OptionsTile, { ...forms.tap, own: undefined, value: kind === 'command' ? undefined : { kind } });

    return {
        forms: { ...forms, options: { ...options.options, chosen: withoutDevice(options.options.chosen) }, tap: turned.tap },
        tile: turned.tile,
    };
}

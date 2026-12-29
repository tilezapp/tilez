import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { DriverCatalog, ResolvedDriver } from '@tilez/driver-host';
import { formFor, isFormComplete, readForm, summarize, withFixedValues, type CommandInfo, type DriverCategory, type Form, type FormField, type FormPath, type SourceDescription, type ValueInfo } from '@tilez/driver-sdk';
import {
    ConditionSchema,
    LIGHT_COLOR,
    NONE,
    PRIMARY_SOURCE,
    boundOptions,
    listOptionsFor,
    optionAt,
    optionSourceOf,
    ownOptions,
    tileOptionsJsonSchema,
    type Connection,
    type Dashboard,
    type DataSource,
    type GaugeStyle,
    type ScreenTile,
    type SlotNeeds,
    type StyleEntry,
    type TileStyle,
} from '@tilez/model';
import { firstGradientColor, tileStyleOf } from '@tilez/tiles';
import { groupByCategory } from '../drivers/driver_groups.ts';
import { SourceSummary, formAskOf, useDriverProbe } from '../drivers/driver_explorer.tsx';
import { ColorField, GradientField, allowsNone, colorWords, gradientWords } from '../forms/color_fields.tsx';
import { ChoiceField, LongTextRow, ScreenRow, SetMark, TextFieldRow } from '../forms/form_rows.tsx';
import { MoveButtons, movedBy, useMovedItem } from '../forms/move_buttons.tsx';
import { SuggestedTextRow } from '../forms/suggested_row.tsx';
import type { Suggestion } from '../forms/suggestions.ts';
import { FormView, MarksItself, MoreOptionsRow, type FieldDescriber, type FieldMarks, type FieldRenderProps, type FieldRenderer } from '../forms/form_view.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { useAsk, Waiting, type Asked } from '../ui/asking.tsx';
import { ChromeNote } from '../ui/chrome_page.tsx';
import { IconGlyph, iconWords } from '../ui/icon_glyph.tsx';
import { ConnectionsDialog } from './connections_dialog.tsx';
import { IconSearch } from './edit_dialogs.tsx';
import { flowConnections } from './flow_connections.ts';
import { GaugeStyleRow } from './gauge_style_picker.tsx';
import { LogOnHubRow, sourceSignature, takesLogging, type HubLogging } from './hub_logging.tsx';
import { withConnectionSettings } from './source_start.ts';
import { knownSourceWords, useSourceWords } from './source_words.ts';
import { SET_MODE, THROUGH, fittingCommand, settingOf, startModes } from './thermostat_fill.ts';
import type { SourceDescribed } from './tile_forms.ts';
import { TileStyleFields } from './tile_style_fields.tsx';

// The fields of a tile's options that the form draws its own way (dashboard-editor spec §5.7): a
// slot (the data of one of the tile's sources, chosen on a screen: the connection, then the
// driver's form, T-8 to T-11), an icon (the icon search), a color (with a swatch), a gradient,
// the command an action sends (asked of its source's driver; a status tile's, which fills its
// states from the command's values, status-tile.md ST-8), and a table's rows (a cell per column, each a text or a reading). The rest is the form's own.

export interface TileOptionsContext {
    readonly shell: Bridge;
    readonly dashboard: Dashboard;
    readonly catalog: DriverCatalog | undefined;
    /** The tile's sources as they are now. */
    readonly sources: Readonly<Record<string, DataSource>>;
    /** Keeps a source's data; the tile is written when the options change, or by `commit`. */
    readonly setSource: (name: string, source: DataSource) => void;
    readonly commit: () => void;
    /**
     * What a slot's driver says of its new source, once it says it: it fills the options beside the
     * slot as they are then (driver-setup DS-9), and names a new tile after its first source (DS-10).
     */
    readonly sourceDescribed: (described: SourceDescribed) => void;
    /** A name for a new source of the slot at `path`, free in the tile. */
    readonly newSourceName: (path: FormPath) => string;
    readonly onAddConnection: (name: string, connection: Connection) => void;
    /** What the command still needs, in words, which only its driver knows (tiles.md TA-11); undefined once it has it. */
    readonly onCommandProblem?: ((problem: string | undefined) => void) | undefined;
    /** The slot to open at once (a new tile's wizard), by its path; its source names the new tile (DS-10). */
    readonly opensFirst: string | undefined;
    /** Whether that slot's screen opens at once: not when the form starts afresh (a style picked, the JSON applied). */
    readonly opensFirstScreen?: boolean | undefined;
    /** Told that the first slot has opened: one on a screen of its own is drawn again each time that screen opens. */
    readonly onFirstOpened?: (() => void) | undefined;
    /** The colors the dashboard already uses, offered first. */
    readonly knownColors: readonly string[];
    /** The tile's own style, under its style rules (dashboard-editor spec §5.10). */
    readonly tileStyle: TileStyle | undefined;
    /** What the dashboard's styles give the tile's style, under its own (tile-styles.md TY-12). */
    readonly inheritedStyle: TileStyle;
    /** The gauge's style, kept in the tile's style but edited with the gauge (issue #24): what it is left out, and a way to set it. */
    readonly gaugeStyle: { readonly fallback: GaugeStyle; readonly set: (style: GaugeStyle | undefined) => void };
    /** Which options the tile sets, and what the others come to (tile-editor.md TE-1, TE-2). */
    readonly marks?: FieldMarks | undefined;
    /** The hub's logging, where the device has a hub that logs (data-logging DL-26). */
    readonly hubLogging?: HubLogging | undefined;
    /**
     * Advanced editing (editor-usability.md EU-11): a data source's row shows its connection and
     * options under its name, and its screen's More is open in place.
     */
    readonly advanced?: boolean | undefined;
}

const keyOf = (path: FormPath) : string => path.join('/');

/** A data source in a line: its connection and what was chosen. */
function describeTileSource(source: DataSource | undefined) : string | undefined {
    if (!source) {
        return undefined;
    }

    const params = Object.entries(source.params).map(([name, value]) => `${name} ${typeof value === 'object' ? '…' : String(value)}`);

    return [source.connection, ...params].join(' · ');
}

/** What a source reads, in a few words for a summary: its connection and the values chosen. */
function shortSource(source: DataSource) : string {
    const values = Object.values(source.params).filter((value) => typeof value === 'string' || typeof value === 'number').map(String);

    return [source.connection, ...values].join(' · ');
}

/** How a tile's own fields read in the summaries of sub-forms and list items: a slot by what it reads. */
export function tileFieldDescriber(context: TileOptionsContext) : FieldDescriber {
    return (field, value) => {
        if (field.schema.slot !== undefined) {
            const source = typeof value === 'string' ? context.sources[value] : undefined;

            // In words where its driver gave them (editor-usability.md EU-30).
            return source ? (knownSourceWords(source) ?? shortSource(source)) : 'not chosen';
        }
        // A gauge's colors are summed up by its coloring alone (issue #24), not each color bare.
        if (field.schema['x-in'] === 'gauge-colors') {
            return '';
        }
        if (field.schema['x-hint'] === 'colors' || field.schema['x-hint'] === 'color') {
            const text = textOf(value);

            // Colors of one's own by their codes; a palette color, a named gradient in words (EU-30).
            if (Array.isArray(value) || text === undefined) {
                return Array.isArray(value) ? value.join(', ') : undefined;
            }

            return field.schema['x-hint'] === 'colors' && !text.startsWith('#') ? gradientWords(text) : colorWords(text);
        }
        if (field.schema['x-hint'] === 'tile-style') {
            return describeStyle(value);
        }

        return undefined;
    };
}

/**
 * The renderer of a tile's own fields, for `FormView`. A gauge's color fields are left out, as its
 * "Colors" row shows them, except on that row's own screen (`inGaugeColors`).
 */
/** Whether a field is a light's or a switch's style when on or off (tile-layout.md TL-5): `onStyle` or `offStyle` at the top of its options. */
const isStateStyle = ({ field, path }: FieldRenderProps) : boolean => path.length === 1 && (field.name === 'onStyle' || field.name === 'offStyle');

/** A swatch for the light's own color: the colors a bulb can take. */
const LIGHT_COLOR_SWATCH = 'conic-gradient(#ff3b30, #ffd60a, #34c759, #0a84ff, #bf5af2, #ff3b30)';

/** Whether a style's background may be the light's color (a light's `onStyle`, TL-5). */
function takesLightColor(schema: Readonly<Record<string, unknown>>) : boolean {
    const background = (schema.properties as Record<string, { anyOf?: { const?: unknown }[] }> | undefined)?.background;

    return background?.anyOf?.some((each) => each.const === LIGHT_COLOR) ?? false;
}

/**
 * A light's or a switch's style when on or off (tile-layout.md TL-5): its background as a row of its
 * own, "Background when on", then the whole style as before ("Tile style when on"). A light's
 * background when on may be its own color. Each row has its own mark (TE-1).
 */
function StateStyleRows(props: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const { field, value, onChange, path, context } = props;
    const style = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    const background = typeof style.background === 'string' ? style.background : undefined;
    const isOn = field.name === 'onStyle';
    const tileBackground = tileStyleOf(context.inheritedStyle, context.tileStyle).background;
    const setBackground = (color: string | undefined) : void => {
        const { background: _old, ...rest } = style;
        const next = color === undefined ? rest : { ...rest, background: color };
        onChange(Object.keys(next).length > 0 ? next : undefined);
    };
    const marks = context.marks;

    return (
        <MarksItself>
            <SetMark isSet={marks?.isSet([...path, 'background']) ?? false}>
                <ColorField
                    label={isOn ? 'Background when on' : 'Background when off'}
                    value={background}
                    fallback={tileBackground === NONE ? undefined : tileBackground}
                    source="As the tile"
                    none={NONE}
                    known={context.knownColors}
                    special={isOn && takesLightColor(field.schema) ? { value: LIGHT_COLOR, label: "The light's color", swatch: LIGHT_COLOR_SWATCH } : undefined}
                    onChange={setBackground}
                />
            </SetMark>
            <SetMark isSet={(marks?.isSet(path) ?? false) && Object.keys(style).some((key) => key !== 'background')}>
                <RuleStyleRow {...props} context={context} />
            </SetMark>
        </MarksItself>
    );
}

/** Whether the tile sets any of its gauge's colors (the fields of the gauge's Colors row): that row's mark (TE-1). */
function gaugeColorsSet({ form, path }: FieldRenderProps, marks: FieldMarks | undefined) : boolean {
    const gauge = path.slice(0, -1);

    return marks !== undefined && form.fields.some((each) => each.schema['x-in'] === 'gauge-colors' && marks.isSet([...gauge, each.name]));
}

/**
 * The name of where a value comes from (tile-editor.md TE-2): a named style by its name; the style
 * for a type ("value tiles' style"); the style for every tile ("dashboard style"). `capital` at the
 * start of a line.
 */
export function styleSourceName(entry: StyleEntry, typeName: string, capital = false) : string {
    const name = entry.name ?? (entry.type ? `${typeName.toLowerCase()} tiles' style` : 'dashboard style');

    return capital ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : name;
}

/**
 * Which of a tile's options it sets, and what the others come to (tile-editor.md TE-1, TE-2): set
 * is what differs from what the dashboard's styles and the defaults give it (`ownOptions`), so a
 * value set back to what it would get is not set (TE-4). What a style can't set (a data source, a
 * command, a credential) is always the tile's: it has no mark.
 */
export function tileFieldMarks(dashboard: Dashboard, tile: ScreenTile, typeName: string) : FieldMarks | undefined {
    if (tile.type === 'group') {
        return undefined;
    }

    const list = dashboard.tileStyles;
    const own = ownOptions(list, tile);
    const bound = boundOptions(tile.type);
    const given = listOptionsFor(list, tile);
    const steps = (path: FormPath) : string[] => path.map(String);
    const isBound = (path: string[]) : boolean => bound.some((each) => each.length <= path.length && each.every((step, index) => step === path[index]));

    return {
        isSet: (path) => {
            const at = steps(path);

            return !isBound(at) && optionAt(own, at) !== undefined;
        },
        inherited: (path) => {
            const at = steps(path);
            const value = optionAt(given, at);
            if (value === undefined) {
                return undefined;
            }

            const entry = optionSourceOf(list, tile, at);

            return { value, source: entry ? styleSourceName(entry, typeName) : 'default' };
        },
    };
}

export function tileFieldRenderer(context: TileOptionsContext, inGaugeColors = false) : FieldRenderer {
    return (props) => {
        const { field } = props;
        const hint = field.schema['x-hint'];
        if (field.schema['x-in'] === 'gauge-colors' && !inGaugeColors) {
            return null;
        }
        if (field.schema.slot !== undefined) {
            return <SlotRow {...props} context={context} />;
        }

        switch (hint) {
            case 'decimals':
                return <DecimalsRow {...props} context={context} />;
            case 'icon':
                return <IconRow {...props} />;
            case 'tile-style':
                return isStateStyle(props) ? <StateStyleRows {...props} context={context} /> : <RuleStyleRow {...props} context={context} />;
            case 'condition':
                return <ConditionRow {...props} />;
            case 'color':
                return (
                    <ColorField
                        label={field.title}
                        description={field.description}
                        value={textOf(props.value)}
                        fallback={textOf(field.defaultValue)}
                        // A gauge's unfilled part: the style's own when left out, or none.
                        none={allowsNone(field.schema) ? NONE : undefined}
                        defaultName={typeof field.schema['x-none'] === 'string' ? field.schema['x-none'] : undefined}
                        known={context.knownColors}
                        onChange={props.onChange}
                    />
                );
            case 'colors':
                return (
                    <GradientField
                        label={field.title}
                        description={field.description}
                        value={typeof props.value === 'string' || Array.isArray(props.value) ? (props.value as string | string[]) : undefined}
                        fallback={textOf(field.defaultValue)}
                        onChange={props.onChange}
                    />
                );
            case 'command':
                return <CommandRows {...props} context={context} />;
            case 'mode-command':
                return <CommandRows {...props} context={context} isMode />;
            case 'command-name':
                return <CommandRows {...props} context={context} isMode fillsStates={false} />;
            case 'thermostat-modes':
                return <ModesRow {...props} context={context} />;
            case 'command-argument':
                // Drawn by the command's rows, which know what argument the command takes.
                return null;
            case 'table-rows':
                return <TableRows {...props} context={context} />;
            case 'gauge-colors':
                return (
                    <>
                        <SetMark isSet={context.marks !== undefined && context.tileStyle?.gaugeStyle !== undefined}>
                            <GaugeStyleRow label="Style" value={context.tileStyle?.gaugeStyle} fallback={context.gaugeStyle.fallback} onChange={context.gaugeStyle.set} />
                        </SetMark>
                        <SetMark isSet={gaugeColorsSet(props, context.marks)}>
                            <GaugeColorsRow {...props} context={context} />
                        </SetMark>
                    </>
                );
            default:
                return undefined;
        }
    };
}

/**
 * A style rule's condition (dashboard-editor spec §5.10 SR-4): refused where it is typed when it does
 * not parse or names something other than the value, saying why; the rule keeps its last good one.
 */
function ConditionRow({ field, value, onChange }: FieldRenderProps) : ReactNode {
    const [problem, setProblem] = useState<string>();

    return (
        <Box>
            <LongTextRow
                label={field.title}
                detail={field.description}
                value={textOf(value)}
                isCode
                placeholder="value > 10"
                onChange={(typed) => {
                    const checked = ConditionSchema.safeParse(typed ?? '');
                    setProblem(checked.success ? undefined : (checked.error.issues[0]?.message ?? 'not a condition'));
                    if (checked.success) {
                        onChange(typed);
                    }
                }}
            />
            {problem ? (
                <Text fontSize="sm" color="red.400" px="4" pb="2" role="alert">
                    Not a condition the tile understands. For example: value &gt; 10, or value &gt;= 5 and value &lt; 10.
                </Text>
            ) : null}
        </Box>
    );
}

/** A style rule's style in a line: what it sets (dashboard-editor spec §5.10). */
function describeStyle(value: unknown) : string {
    const set = typeof value === 'object' && value !== null ? Object.entries(value).filter(([, each]) => each !== undefined) : [];

    return set.length === 0 ? 'Nothing yet' : set.length === 1 ? '1 change' : `${set.length} changes`;
}

/**
 * A style rule's style (SR-7): a row opening the same fields as the tile's "Customize", with what
 * the tile has without the rule as the defaults.
 */
function RuleStyleRow({ field, value, onChange, context }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const style = (typeof value === 'object' && value !== null ? value : {}) as TileStyle;

    return (
        <ScreenRow
            label={field.title}
            value={describeStyle(style)}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="5">
                    {field.description ? (
                        <Text fontSize="sm" color="fg.muted" px="1">
                            {field.description}
                        </Text>
                    ) : null}
                    <TileStyleFields style={style} fallback={tileStyleOf(context.inheritedStyle, context.tileStyle)} known={context.knownColors} hasText hasValue onChange={onChange} />
                </Stack>
            }
        />
    );
}

type Coloring = 'gradient' | 'threshold' | 'single';

const COLORINGS: readonly Coloring[] = ['gradient', 'threshold', 'single'];
const COLORING_NAMES: Readonly<Record<Coloring, string>> = { gradient: 'Gradient', threshold: 'By thresholds', single: 'One color' };
/** The fields each coloring shows on the Colors screen; the unfilled part with every one. */
const COLORING_FIELDS: Readonly<Record<Coloring, readonly string[]>> = { gradient: ['colors', 'track'], threshold: ['thresholds', 'track'], single: ['color', 'track'] };

/** How a gauge is colored, as its drawing takes it: its coloring, else by thresholds where there are any, else one color where one is set. */
export function coloringOf(gauge: Readonly<Record<string, unknown>>) : Coloring {
    if (gauge.coloring === 'gradient' || gauge.coloring === 'threshold' || gauge.coloring === 'single') {
        return gauge.coloring;
    }
    if (Array.isArray(gauge.thresholds) && gauge.thresholds.length > 0) {
        return 'threshold';
    }

    return gauge.color === undefined ? 'gradient' : 'single';
}

/**
 * A gauge switched to `coloring`: what the other colorings had set goes, so that nothing is set
 * that is not used (issue #24). One color starts from the gradient's first.
 */
export function withColoring(gauge: Readonly<Record<string, unknown>>, coloring: Coloring, defaultGradient: unknown) : Record<string, unknown> {
    const { coloring: _coloring, colors, thresholds, color, ...rest } = gauge;
    switch (coloring) {
        case 'gradient':
            return { ...rest, ...(colors === undefined ? {} : { colors }), coloring: 'gradient' };
        case 'threshold':
            return { ...rest, ...(thresholds === undefined ? {} : { thresholds }), coloring: 'threshold' };
        case 'single': {
            const gradient = typeof colors === 'string' || Array.isArray(colors) ? colors : typeof defaultGradient === 'string' || Array.isArray(defaultGradient) ? defaultGradient : 'red-green';
            return { ...rest, color: color ?? firstGradientColor(gradient as string | string[]) ?? '#ffffff', coloring: 'single' };
        }
    }
}

/** A gauge's colors in a line: its coloring and what it has. */
function describeColors(gauge: Readonly<Record<string, unknown>>, defaultGradient: unknown) : string {
    switch (coloringOf(gauge)) {
        case 'gradient':
        {
            const gradient = gauge.colors ?? defaultGradient;
            const named = textOf(gradient);

            return `Gradient · ${Array.isArray(gradient) ? gradient.join(', ') : named === undefined ? '' : gradientWords(named)}`;
        }
        case 'threshold': {
            const count = Array.isArray(gauge.thresholds) ? gauge.thresholds.length : 0;
            return count === 1 ? '1 threshold' : `${count} thresholds`;
        }
        case 'single':
            return `One color · ${colorWords(textOf(gauge.color) ?? '')}`;
    }
}

/**
 * A gauge's colors in one row (issue #24): a screen with the coloring, then only what it uses (the
 * gradient, the thresholds or the one color), and the unfilled part.
 */
function GaugeColorsRow({ scope, setScope, form, path, context }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const coloring = coloringOf(scope);
    const defaultGradient = form.fields.find((each) => each.name === 'colors')?.defaultValue;
    const shown: Form = { fields: form.fields.filter((each) => COLORING_FIELDS[coloring].includes(each.name)) };

    return (
        <ScreenRow
            label="Colors"
            value={describeColors(scope, defaultGradient)}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="5">
                    <SettingsGroup title="Coloring">
                        {COLORINGS.map((each) => (
                            <SettingsRow key={each} title={COLORING_NAMES[each]} isCurrent={each === coloring} opens={false} onClick={() => setScope(withColoring(scope, each, defaultGradient))} />
                        ))}
                    </SettingsGroup>
                    <SettingsGroup>
                        <FormView form={shown} value={scope} onChange={setScope} path={path.slice(0, -1)} renderField={tileFieldRenderer(context, true)} describeField={tileFieldDescriber(context)} marks={context.marks} />
                    </SettingsGroup>
                </Stack>
            }
        />
    );
}

/** A slot: what its source reads, opening the data screen (§5.7, T-8). */
function SlotRow({ field, value, onChange, path, form, context }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const needs = field.schema.slot as SlotNeeds;
    const name = typeof value === 'string' ? value : undefined;
    const source = name === undefined ? undefined : context.sources[name];
    const isFirst = context.opensFirst === keyOf(path) && context.opensFirstScreen !== false;
    const [isOpen, setOpen] = useState(isFirst);

    useEffect(() => {
        if (isFirst) {
            context.onFirstOpened?.();
        }
        // Only as the row appears.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // In words where its driver gives them, else as the file has it (editor-usability.md EU-30); with
    // Advanced editing, the file's words under the names too (EU-11).
    useSourceWords([source], context.catalog, context.dashboard.connections);
    const named = source ? knownSourceWords(source) : undefined;
    const technical = describeTileSource(source);
    const described = named ?? (context.advanced ? technical : source ? shortSource(source) : undefined);
    const shown =
        context.advanced && named !== undefined && technical !== undefined ? (
            <Stack as="span" gap="0" alignItems="flex-end" minW="0">
                <Text as="span" truncate>
                    {named}
                </Text>
                <Text as="span" fontSize="xs" color="fg.muted" truncate>
                    {technical}
                </Text>
            </Stack>
        ) : described;

    // What the driver says of the source comes after it is kept: the forms' state applies it to the
    // options as they are by then. What the slot's earlier source gives counts as filled by it.
    const describe = async (target: string, describing: Promise<SourceDescription | undefined>, describingEarlier: Promise<SourceDescription | undefined>) : Promise<void> => {
        const [describedNow, earlier] = await Promise.all([describing, describingEarlier]);

        context.sourceDescribed({ path, form, name: target, gives: describedNow?.gives, commands: describedNow?.commands, earlierGives: earlier?.gives, label: describedNow?.label });
    };

    // A command goes nowhere without its source, also an action tile's, whose field has a default name.
    const isNeeded = field.isRequired || (needs.commands === true && needs.whenUnset === undefined);

    // A slot that means something when left empty (a trend's: the same as the value) says so on its
    // screen, as the first of two choices; the connection comes with the other (tile-editor.md TE-9).
    const isChoice = needs.whenUnset !== undefined && !field.isRequired && field.defaultValue === undefined;
    const [isPicked, setPicked] = useState(false);
    const hasOwn = name !== undefined || isPicked;

    const editor = (
        <SlotEditor
            context={context}
            needs={needs}
            current={source}
            canRemove={!isChoice && !field.isRequired && field.defaultValue === undefined && name !== undefined}
            onRemove={() => {
                setOpen(false);
                onChange(undefined);
            }}
            onComplete={(complete, gives, givesEarlier) => {
                const target = name ?? context.newSourceName(path);
                context.setSource(target, complete);
                if (target === name) {
                    context.commit();
                } else {
                    onChange(target);
                }
                void describe(target, gives, givesEarlier);
            }}
        />
    );

    return (
        <ScreenRow
            label={field.title}
            // Only a needed slot left empty is a warning; an optional one says what empty means.
            value={shown ?? (isNeeded ? 'Not chosen' : (needs.whenUnset ?? 'None'))}
            valueColor={described || !isNeeded ? undefined : '#fbbf24'}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => {
                setOpen(false);
                setPicked(false);
            }}
            screen={
                isChoice ? (
                    <Stack gap="6">
                        <SettingsGroup>
                            <SettingsRow
                                title={needs.whenUnset ?? 'None'}
                                isCurrent={!hasOwn}
                                opens={false}
                                onClick={() => {
                                    setPicked(false);

                                    if (name !== undefined) {
                                        onChange(undefined);
                                    }
                                }}
                            />
                            <SettingsRow title="Another data source" isCurrent={hasOwn} opens={false} onClick={() => setPicked(true)} />
                        </SettingsGroup>
                        {hasOwn ? editor : null}
                    </Stack>
                ) : editor
            }
        />
    );
}

const NO_CONFIG: Record<string, unknown> = {};

/**
 * A form without the refresh interval, for a slot that takes only a live video: the stream plays
 * on its own, and how often its address is asked again is the driver's matter (the owner, 2026-11-19).
 */
function withoutRefresh(form: Form) : Form {
    return {
        fields: form.fields.filter((field) => field.name !== 'refreshInterval'),
        ...(form.alternatives ? { alternatives: form.alternatives.map((alternative) => ({ ...alternative, form: withoutRefresh(alternative.form) })) } : {}),
    };
}

/** The driver form's value from a source: its parameters, and its refresh interval, which the file keeps beside them. */
function formValueOf(source: DataSource | undefined) : Record<string, unknown> {
    if (!source) {
        return {};
    }

    return { ...source.params, ...(source.refreshInterval !== undefined ? { refreshInterval: source.refreshInterval } : {}) };
}

interface SlotEditorProps {
    context: TileOptionsContext;
    needs: SlotNeeds;
    current: DataSource | undefined;
    canRemove: boolean;
    onRemove: () => void;
    /**
     * Called with the source each time its form is complete, what the driver says of it, once it does,
     * and what it says of the source the slot had before, on the same connection.
     */
    onComplete: (source: DataSource, described: Promise<SourceDescription | undefined>, describedEarlier: Promise<SourceDescription | undefined>) => void;
}

/** A slot's data on its screen: the connection (or a new one, C-6), then the driver's form (T-9), then what it gives. */
function SlotEditor({ context, needs, current, canRemove, onRemove, onComplete }: SlotEditorProps) : ReactNode {
    const { shell, dashboard, catalog } = context;
    const names = needs.starts ? flowConnections(dashboard, catalog) : Object.keys(dashboard.connections);
    const [connection, setConnection] = useState<string | undefined>(current?.connection ?? (names.length === 1 ? names[0] : undefined));
    const [isAdding, setAdding] = useState(false);
    const [value, setValue] = useState<Record<string, unknown>>(() => formValueOf(current));

    const driverName = (name: string) : string => {
        const resolved = catalog?.resolve(dashboard.connections[name]?.driver ?? '');

        return resolved?.ok ? resolved.manifest.name : (dashboard.connections[name]?.driver ?? '');
    };
    const driverCategory = (name: string) : DriverCategory | undefined => {
        const resolved = catalog?.resolve(dashboard.connections[name]?.driver ?? '');

        return resolved?.ok ? resolved.manifest.category : undefined;
    };
    // Resolved once per connection: the probe restarts when its driver changes.
    const connectionDriver = connection === undefined ? undefined : dashboard.connections[connection]?.driver;
    const resolved: ResolvedDriver | undefined = useMemo(() => (connectionDriver === undefined ? undefined : catalog?.resolve(connectionDriver)), [catalog, connectionDriver]);
    const driver = resolved?.ok ? resolved : undefined;
    // A slot that only sends commands has no use for what narrows a reading (an attribute), nor one that only shows for where commands go.
    const form = useMemo(() => {
        const read = readForm(driver?.manifest.sourceSchema);
        const form = needs.gives.every((kind) => kind === 'video') ? withoutRefresh(read) : read;

        return formFor(form, needs.starts ? 'starting' : needs.sets ? 'setting' : needs.commands ? 'commands' : needs.sends ? 'both' : 'reading');
    }, [driver, needs.starts, needs.sets, needs.commands, needs.sends, needs.gives]);
    const probe = useDriverProbe(shell, connection ?? '', connection === undefined ? NO_CONFIG : dashboard.connections[connection]!.config, driver);
    const ask = useMemo(() => (probe ? formAskOf(probe, form) : undefined), [probe, form]);
    const isEmpty = form.fields.length === 0 && (form.alternatives ?? []).length === 0;
    // How often it is read, and what it gives, are behind More (editor-usability.md EU-8).
    const refreshField = form.fields.find((field) => field.name === 'refreshInterval');
    const mainForm = useMemo(() => withoutRefresh(form), [form]);

    const sourceOf = (chosen: string, formValue: Record<string, unknown>) : DataSource => {
        const { refreshInterval, ...params } = withFixedValues(form, formValue);
        return { connection: chosen, params, ...(typeof refreshInterval === 'number' ? { refreshInterval } : {}) };
    };
    /** What the driver says of a source (what it gives, its name); nothing where it cannot say. */
    const describe = async (source: DataSource) : Promise<SourceDescription | undefined> => {
        try {
            return probe ? await probe.ask({ kind: 'describe', options: source.params }) : undefined;
        } catch {
            // A driver that cannot describe it leaves the tile as it is.
            return undefined;
        }
    };
    const change = (chosen: string, formValue: Record<string, unknown>) : void => {
        setValue(formValue);
        if (driver && !isEmpty && isFormComplete(form, formValue)) {
            const source = sourceOf(chosen, formValue);

            const earlier = current?.connection === chosen && current.connection === connection ? describe(current) : Promise.resolve(undefined);

            onComplete(source, describe(source), earlier);
        }
    };

    // What the connection still says of the source, such as a place: filled in once, as the connection
    // is opened or chosen, so that it can be changed or cleared here. A tile that already has this
    // data keeps it as it is until something is changed.
    useEffect(() => {
        if (connection === undefined || !driver) {
            return;
        }

        const started = withConnectionSettings(form, value, dashboard.connections[connection]?.config ?? NO_CONFIG);

        if (started === value) {
            return;
        }

        if (current?.connection === connection) {
            setValue(started);
        } else {
            change(connection, started);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connection, driver]);

    // What the chosen source gives, for logging it on the hub (data-logging DL-26).
    const complete = connection !== undefined && driver && !isEmpty && isFormComplete(form, value) ? sourceOf(connection, value) : undefined;
    const completeKey = complete ? JSON.stringify(complete) : undefined;
    const [gives, setGives] = useState<{ key: string; gives: ValueInfo | undefined }>();
    const signature = context.hubLogging ? sourceSignature(dashboard, complete) : undefined;

    useEffect(() => {
        if (!complete || completeKey === undefined || signature === undefined) {
            return undefined;
        }

        let isCurrent = true;

        void describe(complete).then((described) => {
            if (isCurrent) {
                setGives({ key: completeKey, gives: described?.gives });
            }
        });

        return () => {
            isCurrent = false;
        };
        // Asked again for another source (its key), not for each new object of the same.
    }, [completeKey, probe, signature]);

    const logRow = context.hubLogging && signature !== undefined && gives !== undefined && gives.key === completeKey && takesLogging(needs, gives.gives) ? <LogOnHubRow hubLogging={context.hubLogging} signature={signature} /> : null;
    const choose = (name: string) : void => {
        if (name !== connection) {
            setValue({});
        }
        setConnection(name);
    };

    // In groups by their driver's category (driver-categories.md DC-5).
    const connectionOptions = groupByCategory(names, (name) => ({ name, category: driverCategory(name) })).flatMap((group) =>
        group.items.map((name) => ({ value: name, label: name, detail: driverName(name), section: group.title })));

    let rows: ReactNode = null;
    let notes: ReactNode = null;
    if (connection !== undefined) {
        if (!resolved) {
            rows = <Waiting text="Loading…" />;
        } else if (!resolved.ok) {
            notes = <ChromeNote status="warning" text={`This connection does not work here: ${resolved.reason}.`} />;
        } else if (isEmpty) {
            notes = <ChromeNote status="info" text="There is nothing to choose from this connection here." />;
        } else if (probe) {
            // A flow gives nothing to sum up.
            const summary = !needs.starts && isFormComplete(form, value) ? <SourceSummary probe={probe} options={withFixedValues(form, value)} showsOptions={false} /> : null;
            const behind = (
                <>
                    {refreshField ? (
                        <SettingsGroup>
                            <FormView form={{ fields: [refreshField] }} value={value} onChange={(next) => change(connection, next)} />
                        </SettingsGroup>
                    ) : null}
                    {summary}
                </>
            );

            // The driver's fields, in layers where it marks them (QEU-2); then More, or with Advanced editing its contents in place.
            rows = (
                <>
                    <FormView key={connection} form={mainForm} value={value} onChange={(next) => change(connection, next)} ask={ask} needs={needs} layers={context.advanced ? 'open' : 'closed'} />
                    {!context.advanced && (refreshField || summary) ? (
                        <MoreOptionsRow label="More" isSet={refreshField !== undefined && value.refreshInterval !== undefined} isMarked>
                            {behind}
                        </MoreOptionsRow>
                    ) : null}
                </>
            );
            notes = context.advanced ? behind : null;
        }
    }

    return (
        <Stack gap="6">
            <SettingsGroup>
                <ChoiceField
                    label="Connection"
                    options={connectionOptions}
                    value={connection}
                    onChange={(name) => name !== undefined && choose(name)}
                    placeholder={names.length === 0 ? 'None yet' : 'Choose…'}
                    helper="Where the data comes from, such as Home Assistant."
                    extras={[{ label: 'New connection…', onSelect: () => setAdding(true) }]}
                />
                {rows}
            </SettingsGroup>
            {notes}
            {logRow}
            {canRemove ? (
                <SettingsGroup>
                    <SettingsRow icon="trash" title="Remove" color="#f87171" opens={false} onClick={onRemove} />
                </SettingsGroup>
            ) : null}
            {isAdding ? (
                <ConnectionsDialog
                    shell={shell}
                    dashboard={dashboard}
                    startsAdding
                    onKeep={(name, added) => {
                        context.onAddConnection(name, added);
                        choose(name);
                    }}
                    onDelete={() => {}}
                    onClose={() => setAdding(false)}
                />
            ) : null}
        </Stack>
    );
}

/** A value tile's decimals (editor-usability.md EU-5): its number format's four simplest. */
const DECIMALS: readonly Suggestion[] = [
    { value: '0', label: 'No decimals' },
    { value: '0.0', label: '1 decimal' },
    { value: '0.00', label: '2 decimals' },
    { value: '0.000', label: '3 decimals' },
];

/**
 * Decimals (EU-5), over the number format that Number format, under More options, also sets: 0 to
 * 3, or Other… for a format of one's own, shown as "Other (#,##0.0)". Marked where the tile sets
 * its number format.
 */
function DecimalsRow({ scope, setScope, form, path, context }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const base = path.slice(0, -1);
    const format = typeof scope.numberFormat === 'string' ? scope.numberFormat : undefined;
    const fallback = context.marks?.inherited([...base, 'numberFormat'])?.value ?? form.fields.find((field) => field.name === 'numberFormat')?.defaultValue;
    const fallbackLabel = typeof fallback === 'string' ? (DECIMALS.find((decimals) => decimals.value === fallback)?.label ?? `Other (${fallback})`) : undefined;

    return (
        <MarksItself>
            <SetMark isSet={context.marks?.isSet([...base, 'numberFormat']) ?? false}>
                <SuggestedTextRow
                    label="Decimals"
                    detail="Digits after the decimal point."
                    value={format}
                    suggestions={DECIMALS}
                    isOptional={false}
                    placeholder={fallbackLabel === undefined ? undefined : `${fallbackLabel} (standard)`}
                    otherLabel={(own) => `Other (${own})`}
                    onChange={(next) => {
                        const { numberFormat: _old, ...rest } = scope;

                        setScope(next === undefined ? rest : { ...rest, numberFormat: next });
                    }}
                />
            </SetMark>
        </MarksItself>
    );
}

/** An icon: its name and glyph, opening the icon search; "Default" goes back to the tile's own. */
function IconRow({ field, value, onChange }: FieldRenderProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const name = typeof value === 'string' ? value : undefined;
    const fallback = typeof field.defaultValue === 'string' ? field.defaultValue : undefined;

    return (
        <ScreenRow
            label={field.title}
            value={
                name ? (
                    <Box display="inline-flex" alignItems="center" gap="2">
                        <IconGlyph name={name} size={18} color="#d4d4d8" />
                        <Text truncate>{iconWords(name)}</Text>
                    </Box>
                ) : fallback ? `Standard icon (${iconWords(fallback)})` : 'None'
            }
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <IconSearch
                    none={fallback ? `Standard icon (${iconWords(fallback)})` : 'No icon'}
                    onPick={(picked) => {
                        onChange(picked);
                        setOpen(false);
                    }}
                />
            }
        />
    );
}

const textOf = (value: unknown) : string | undefined => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);

/**
 * The command a tile keeps with a device just chosen: its own where the device takes it (a new
 * action tile's is `on`), or else the only one there is; none where one is to be picked.
 */
export function commandWith(commands: readonly CommandInfo[], chosen: string | undefined) : string | undefined {
    if (commands.some((command) => command.name === chosen)) {
        return chosen;
    }

    return commands.length === 1 ? commands[0]!.name : undefined;
}

/** Whether a value is one the command could take: what another device's command of the same name had may not be (a number, for a yes or no). */
export function fitsArgument(command: CommandInfo | undefined, value: unknown) : boolean {
    const argument = command?.argument;

    if (value === undefined) {
        return true;
    }
    if (!argument) {
        return false;
    }
    if (argument.values) {
        return argument.values.some((each) => String(each.value) === String(value));
    }

    return argument.kind === 'text' || (value !== '' && Number.isFinite(Number(value)));
}

/** The value a command still needs, in words (tiles.md TA-11); none for a command that takes none, or works without. */
export function missingArgument(command: CommandInfo | undefined, value: unknown) : string | undefined {
    const argument = command?.argument;

    if (!argument || argument.isOptional || (value !== undefined && value !== '')) {
        return undefined;
    }

    return `${argument.label ?? 'Value'} is not set`;
}

/** What the driver says of the data source that `scope` names (`source`, or the one it is set `through`), asked when it changes; nothing asked while `isAsked` is off. */
function useDescribedSource(context: TileOptionsContext, scope: Readonly<Record<string, unknown>>, isAsked = true) : { source: DataSource | undefined; sourceKey: string | undefined; asked: Asked<SourceDescription> | undefined; retry: () => void } {
    const name = typeof scope[THROUGH] === 'string' ? scope[THROUGH] : typeof scope.source === 'string' ? scope.source : PRIMARY_SOURCE;
    const source = context.sources[name];
    const connection = source && isAsked ? context.dashboard.connections[source.connection] : undefined;
    const resolved = useMemo(() => (connection ? context.catalog?.resolve(connection.driver) : undefined), [connection, context.catalog]);
    const probe = useDriverProbe(context.shell, source?.connection ?? '', connection?.config ?? NO_CONFIG, resolved?.ok ? resolved : undefined);
    const options = source?.params ?? {};
    const sourceKey = source ? JSON.stringify([source.connection, options]) : undefined;
    const [asked, retry] = useAsk<SourceDescription>(probe ? sourceKey : undefined, () => (probe ? probe.ask({ kind: 'describe', options }) : Promise.reject(new Error('no source'))));

    return { source, sourceKey, asked, retry };
}

/**
 * A thermostat's allowed modes (thermostat-tile.md TV-4, TV-5): the form's own list, which while it is
 * empty offers the device's modes to start from, else the usual ones.
 */
function ModesRow({ value, scope, form, formRow, context }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const isEmpty = !Array.isArray(value) || value.length === 0;
    const { asked } = useDescribedSource(context, scope, isEmpty);
    // A thermostat that is one device has no command to choose: it takes this one.
    const command = form.fields.some((field) => field.name === 'command') ? scope.command : SET_MODE;
    const values = asked?.status === 'done' ? asked.value.commands.find((each) => each.name === command)?.argument?.values : undefined;

    return formRow(isEmpty ? { label: values ? 'Start with the device\'s modes' : 'Start with Auto, Heat, Cool and Off', items: startModes(values) } : undefined);
}

/**
 * The command a tile sends, from its source's commands: an action's with its argument; a status
 * tile's (`isMode`) without one, or none, and its states filled from the command's values while it
 * has none (status-tile.md ST-8, QS-3); a thermostat's (`fillsStates` off), only its name.
 */
function CommandRows({ field, value, scope, setScope, form, context, isMode = false, fillsStates = true }: FieldRenderProps & { context: TileOptionsContext; isMode?: boolean; fillsStates?: boolean }) : ReactNode {
    const { source, sourceKey, asked, retry } = useDescribedSource(context, scope);
    const described = asked?.status === 'done' ? asked.value.commands : [];
    // A set point or a mode is a value: a source whose commands take none cannot set it (thermostat-tile.md TV-14).
    const commands = fillsStates || described.some((command) => command.argument !== undefined) ? described : [];
    const chosen = typeof value === 'string' ? value : undefined;
    const selected: CommandInfo | undefined = commands.find((command) => command.name === chosen);
    const argument = selected?.argument;
    // The value while it is typed, before the field gives it: what is missing follows it at once, so that Done takes one tap.
    const [typing, setTyping] = useState<string>();
    const set = (command: string | undefined, commandArgument: unknown) : void => {
        setTyping(undefined);
        const { command: _command, argument: _argument, ...rest } = scope;
        setScope({ ...rest, ...(command !== undefined ? { command } : {}), ...(commandArgument !== undefined ? { argument: commandArgument } : {}) });
    };
    // A tile as it was opened keeps its command, also one its device does not name; another device may not take it.
    const [openedKey] = useState(sourceKey);
    const kept = isMode || asked?.status !== 'done' || sourceKey === openedKey ? chosen : commandWith(commands, chosen);

    // The source the value was last known to be for: another's may take other values under the same command.
    const valueFor = useRef(openedKey);

    useEffect(() => {
        const isOther = asked?.status === 'done' && valueFor.current !== sourceKey;

        if (isOther) {
            valueFor.current = sourceKey;
        }

        if (kept !== chosen || (isOther && !isMode && selected !== undefined && !fitsArgument(selected, scope.argument))) {
            set(kept, undefined);
        }
        // Once per answer, which is the chosen device's: what is picked after that stands.
    }, [asked]);

    const problem = isMode || !source ? undefined : missingArgument(selected, typing === undefined ? scope.argument : typing.trim());

    useEffect(() => {
        context.onCommandProblem?.(problem);

        // Not held up by a command that is no longer there (the tap goes to a screen instead).
        return () => context.onCommandProblem?.(undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [problem]);

    const setMode = (command: string | undefined) : void => {
        const { command: _command, ...rest } = scope;
        const values = commands.find((each) => each.name === command)?.argument?.values;
        const hasStates = Array.isArray(scope.states) && scope.states.length > 0;
        const filled = fillsStates && values && !hasStates ? { states: values.map((each) => ({ value: each.value, ...(each.label ? { text: each.label } : {}) })) } : {};
        // A thermostat's modes start from the command's too (thermostat-tile.md TV-5).
        const hasModes = !form.fields.some((each) => each.name === 'modes') || (Array.isArray(scope.modes) && scope.modes.length > 0);
        const modes = command !== undefined && !hasModes ? { modes: startModes(values) } : {};

        setScope({ ...rest, ...(command !== undefined ? { command } : {}), ...filled, ...modes });
    };

    // Set through its own source again: the command of the other one may not be one of it (TV-14).
    const through = scope[THROUGH];
    const throughBefore = useRef(through);

    useEffect(() => {
        if (fillsStates || asked?.status !== 'done' || through === throughBefore.current) {
            return;
        }

        throughBefore.current = through;

        const sets = settingOf(form);

        if (through === undefined && sets && selected === undefined) {
            setMode(fittingCommand(commands, sets)?.name);
        }
        // Once the driver has answered for the source it is set through now.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked]);

    if (!source) {
        return <ScreenRow label={field.title} value="Choose the data source first" isDisabled isOpen={false} onOpen={() => {}} onClose={() => {}} screen={null} />;
    }

    if (isMode) {
        return (
            <ChoiceField
                label={field.title}
                options={commands.map((command) => ({ value: command.name, label: command.label ?? command.name, detail: argumentDetail(command.argument) }))}
                value={chosen}
                isOptional
                onChange={setMode}
                placeholder={!fillsStates && asked?.status === 'done' && commands.length === 0 ? (described.length === 0 ? 'None: only shown' : 'None takes a value') : 'Choose…'}
                helper={field.description}
                waiting={!asked || asked.status === 'waiting' ? 'Loading commands…' : undefined}
                failed={asked?.status === 'failed' ? { reason: asked.reason, onRetry: retry } : undefined}
            />
        );
    }

    return (
        <>
            <ChoiceField
                label={field.title}
                options={commands.map((command) => ({
                    value: command.name,
                    label: command.label ?? command.name,
                    detail: argumentDetail(command.argument),
                }))}
                value={chosen}
                onChange={(picked) => set(picked, undefined)}
                placeholder={asked?.status === 'done' && commands.length === 0 ? 'This device has no commands' : 'Choose…'}
                helper={field.description}
                waiting={!asked || asked.status === 'waiting' ? 'Loading commands…' : undefined}
                failed={asked?.status === 'failed' ? { reason: asked.reason, onRetry: retry } : undefined}
            />
            {selected && argument?.values ? (
                // One of a list (a charger's mode, EVCC spec EV-17): picked, not typed.
                <ChoiceField
                    label={argument.label ?? 'Value'}
                    options={argument.values.map((each) => ({ value: String(each.value), label: each.label ?? String(each.value), ...(each.label ? { detail: String(each.value) } : {}) }))}
                    value={scope.argument === undefined ? undefined : String(scope.argument)}
                    onChange={(picked) => set(selected.name, picked === undefined ? undefined : argument.kind === 'number' ? Number(picked) : picked)}
                    placeholder="Choose…"
                />
            ) : selected && argument ? (
                <TextFieldRow
                    key={`${selected.name}:${textOf(scope.argument) ?? ''}`}
                    label={argument.label ?? 'Value'}
                    type={argument.kind === 'number' ? 'number' : 'text'}
                    isTechnical
                    placeholder={argument.isOptional ? 'None' : argument.kind === 'number' ? `A number${argument.unit ? ` in ${argument.unit}` : ''}` : 'A text'}
                    value={textOf(scope.argument)}
                    onChange={(text) => set(selected.name, text === undefined ? undefined : argument.kind === 'number' ? Number(text) : text)}
                    onTyping={setTyping}
                />
            ) : null}
        </>
    );
}

/** What a command's argument is, in the list of commands: one of a list, or a number or a text. */
function argumentDetail(argument: CommandInfo['argument']) : string | undefined {
    if (!argument) {
        return undefined;
    }
    if (argument.values) {
        return argument.values.map((each) => each.label ?? String(each.value)).join(', ');
    }

    return `with ${argument.isOptional ? 'or without ' : ''}${argument.kind === 'number' ? 'a number' : 'a text'}${argument.unit ? ` in ${argument.unit}` : ''}`;
}

/** A table cell as a form: a text, or a reading with its format, transform and color. */
function cellForm() : Form {
    const table = tileOptionsJsonSchema('table') as { properties: { rows: { items: { items: { anyOf: Record<string, unknown>[] } } } } };
    const reading = table.properties.rows.items.items.anyOf.find((variant) => variant.type === 'object') ?? {};

    return readForm({
        type: 'object',
        oneOf: [
            { title: 'Text', description: 'words that do not change', properties: { text: { type: 'string', title: 'Text' } } },
            { ...reading, title: 'From a data source', description: 'a number from one of the tile\'s data sources' },
        ],
    });
}

const cellValueOf = (cell: unknown) : Record<string, unknown> => (typeof cell === 'string' ? { text: cell } : typeof cell === 'object' && cell !== null ? (cell as Record<string, unknown>) : { text: '' });

/**
 * The cell as the file writes it: a string for a text, the reading's object otherwise, also while
 * its source is not chosen yet (the dialog then says it is not finished). An empty value is the
 * other way just chosen: a text that becomes a reading, or a reading that becomes a text.
 */
function cellOf(value: Record<string, unknown>, before: unknown) : unknown {
    if ('text' in value) {
        return typeof value.text === 'string' ? value.text : '';
    }
    if (Object.keys(value).length === 0) {
        return typeof before === 'string' ? {} : '';
    }

    return value;
}

/** A table's rows (the one hand-made part, §5.7): each row a screen with a cell per column. */
function TableRows({ field, value, scope, path, context, onChange }: FieldRenderProps & { context: TileOptionsContext }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const columns = Array.isArray(scope.columns) ? (scope.columns as { label?: string }[]) : [];
    const rows = Array.isArray(value) ? (value as unknown[][]) : [];
    const form = useMemo(cellForm, []);
    const renderField = useMemo(() => tileFieldRenderer(context), [context]);
    const describeField = useMemo(() => tileFieldDescriber(context), [context]);
    const write = (next: unknown[][]) : void => onChange(next);
    const { moved, track, done } = useMovedItem();

    return (
        <ScreenRow
            label={field.title}
            value={rows.length === 0 ? 'None' : `${rows.length}`}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <Text fontSize="sm" color="fg.muted" px="1">
                        {field.description}
                    </Text>
                    <SettingsGroup>
                        {rows.map((row, index) => (
                            <TableRow
                                key={index}
                                index={index}
                                row={row}
                                columns={columns}
                                form={form}
                                path={[...path, index]}
                                renderField={renderField}
                                describeField={describeField}
                                end={
                                    <MoveButtons
                                        label={`Row ${index + 1}`}
                                        index={index}
                                        count={rows.length}
                                        focus={moved?.index === index ? moved.by : undefined}
                                        onFocused={done}
                                        onMove={(by) => {
                                            write(movedBy(rows, index, by));
                                            track(index, by);
                                        }}
                                    />
                                }
                                onChange={(next) => write(rows.map((other, at) => (at === index ? next : other)))}
                                onRemove={() => write(rows.filter((_, at) => at !== index))}
                            />
                        ))}
                        <SettingsRow icon="plus" title="Add row" color="#7bcb55" opens={false} onClick={() => write([...rows, columns.map(() => '')])} />
                    </SettingsGroup>
                </Stack>
            }
        />
    );
}

interface TableRowProps {
    index: number;
    row: readonly unknown[];
    columns: readonly { label?: string }[];
    form: Form;
    path: FormPath;
    renderField: FieldRenderer;
    describeField: FieldDescriber;
    /** Its arrows, beside the row (reordering.md RO-1). */
    end: ReactNode;
    onChange: (row: unknown[]) => void;
    onRemove: () => void;
}

/** One row of a table: a cell per column, then removing it; moving it is on the row. */
function TableRow({ index, row, columns, form, path, renderField, describeField, end, onChange, onRemove }: TableRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const summary = row.map((cell) => (typeof cell === 'string' ? cell : summarize(form, cellValueOf(cell), describeField))).filter((part) => part !== '').join(' · ');

    return (
        <ScreenRow
            label={`Row ${index + 1}`}
            value={summary || 'Empty'}
            end={end}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <SettingsGroup>
                        {columns.map((column, at) => (
                            <CellRow
                                key={at}
                                label={column.label || `Column ${at + 1}`}
                                cell={row[at]}
                                form={form}
                                path={[...path, at]}
                                renderField={renderField}
                                describeField={describeField}
                                onChange={(cell) => onChange(columns.map((_, other) => (other === at ? cell : (row[other] ?? ''))))}
                            />
                        ))}
                    </SettingsGroup>
                    <SettingsGroup>
                        <SettingsRow
                            icon="trash"
                            title="Remove"
                            color="#f87171"
                            opens={false}
                            onClick={() => {
                                setOpen(false);
                                onRemove();
                            }}
                        />
                    </SettingsGroup>
                </Stack>
            }
        />
    );
}

/** One cell: a text or a reading, on its own screen. */
function CellRow(props: { label: string; cell: unknown; form: Form; path: FormPath; renderField: FieldRenderer; describeField: FieldDescriber; onChange: (cell: unknown) => void }) : ReactNode {
    const { label, cell, form, path, renderField, describeField, onChange } = props;
    const [isOpen, setOpen] = useState(false);
    const value = cellValueOf(cell);

    return (
        <ScreenRow
            label={label}
            value={typeof cell === 'string' ? cell || 'Empty' : summarize(form, value, describeField) || 'A value'}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <SettingsGroup>
                    <FormView form={form} value={value} onChange={(next) => onChange(cellOf(next, cell))} path={path} renderField={renderField} describeField={describeField} initialWay={typeof cell === 'object' && cell !== null ? 1 : 0} />
                </SettingsGroup>
            }
        />
    );
}

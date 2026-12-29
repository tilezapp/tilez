import { Fragment, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Stack, Text } from '@chakra-ui/react';
import {
    activeAlternative,
    asksWith,
    choiceLabels,
    chooseAlternative,
    dependencyValues,
    fieldState,
    fieldsInPlay,
    growingNote,
    hasValue,
    isFormComplete,
    jsonToCheck,
    messageProblem,
    readForm,
    setField,
    summarize,
    takesOnlyChoice,
    typedExample,
    type Choice,
    type Form,
    type FormField,
    type FormPath,
    type FormValue,
    type SourceDescription,
} from '@tilez/driver-sdk';
import type { SlotNeeds } from '@tilez/model';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { useAsk, useAskAgain, Waiting, Failed } from '../ui/asking.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { ChoiceField, JsonObjectRow, jsonProblem, LongTextRow, ScreenRow, SetMark, TextFieldRow, ToggleRow, WaitingRow, type NumberRange } from './form_rows.tsx';
import { MoveButtons, movedBy, useMovedItem } from './move_buttons.tsx';
import { isStandard, losesSettings, withPart } from './parts.ts';
import { SuggestedTextRow } from './suggested_row.tsx';
import { suggestionsFor } from './suggestions.ts';

// A form from `@tilez/driver-sdk`'s form language (dashboard-editor spec §5.6), as rows for a
// `SettingsGroup`: a choice, a text, a switch, a sub-form or a list that opens a screen of its own
// (to any depth), a sub-form the driver gives at run time, and, where the form has alternatives,
// the way first. A field that waits for others is grayed, saying for what; a hidden one is left
// out. What a change clears, and what shows, is the SDK's (`setField`, `fieldState`).

/** More choices than this get a filter. */
const FILTER_FROM = 12;

/** What the form asks whoever knows the answers: a driver, through its probe. */
export interface FormAsk {
    /** The values a listed field can take, given the whole form's value (`root`). */
    choices(field: FormField, path: FormPath, root: FormValue) : Promise<Choice[]>;
    /** The JSON Schema of a sub-form the driver gives at run time. */
    form(path: FormPath, root: FormValue) : Promise<Record<string, unknown>>;
    /** What the source gives as the whole form's value stands; left out where nothing can tell. */
    describe?(root: FormValue) : Promise<SourceDescription>;
}

/**
 * Whether a choice fits a slot (T-10): what it gives, or what it leads to (`offers`), is among what
 * the slot needs. A choice the driver says nothing about fits: it cannot be judged.
 */
export function fitsSlot(choice: Choice, needs: SlotNeeds | undefined) : boolean {
    if (!needs || needs.gives.length === 0) {
        return true;
    }
    if (!choice.gives && !choice.offers) {
        return true;
    }

    return (choice.gives !== undefined && needs.gives.includes(choice.gives.kind)) || (choice.offers ?? []).some((kind) => needs.gives.includes(kind));
}

/**
 * The one choice to choose for the user (T-13): the only one that fits the slot, by what it gives;
 * none where another fits too, or the one that fits only leads further. Choices that say nothing
 * of what they give (an attribute with no value now) do not count: they cannot be said to fit.
 */
export function onlyFitting(choices: readonly Choice[], needs: SlotNeeds | undefined) : Choice | undefined {
    if (!needs || needs.gives.length === 0) {
        return undefined;
    }

    const fitting = choices.filter((choice) => (choice.gives !== undefined || choice.offers !== undefined) && fitsSlot(choice, needs));
    const [only] = fitting;

    return fitting.length === 1 && only?.gives !== undefined && needs.gives.includes(only.gives.kind) ? only : undefined;
}

/** Every choice, and when some do not fit the slot, those that do first, in sections of their own. */
export function choiceOptions(choices: readonly Choice[], needs: SlotNeeds | undefined) : { value: string; label: string; detail?: string; section?: string }[] {
    const fitting = choices.filter((choice) => fitsSlot(choice, needs));
    if (fitting.length === choices.length || fitting.length === 0) {
        return [...choices];
    }

    return [
        ...fitting.map((choice) => ({ ...choice, section: 'Fits this tile' })),
        ...choices.filter((choice) => !fitsSlot(choice, needs)).map((choice) => ({ ...choice, section: 'Other' })),
    ];
}

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A typed value from what the user typed or picked: a number for a number field. */
function typedValue(field: FormField, text: string | undefined) : unknown {
    if (text === undefined) {
        return undefined;
    }
    if ((field.kind === 'text' || field.kind === 'choice') && field.valueType === 'number') {
        const number = Number(text);

        return Number.isFinite(number) ? number : undefined;
    }

    return text;
}

/**
 * Whether a choice offers "None": an optional one without a default. With a default, "None" would
 * only mean the default again, under another name.
 */
const canClear = (field: FormField) : boolean => !field.isRequired && field.defaultValue === undefined;

/** Whether a switch shows on: as set, else as it is when left out (a radar's Smooth is on). */
export const isSwitchedOn = (field: FormField, value: unknown) : boolean => (value ?? field.defaultValue) === true;

/** A needed value that is missing, as a slot's "Not chosen". */
const NOT_FINISHED_COLOR = '#fbbf24';

const shown = (value: unknown) : string | undefined => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);

/** What a renderer of a field of its own gets (a tile's slot, an icon): the field, its value, and the object it is in. */
export interface FieldRenderProps {
    readonly field: FormField;
    readonly value: unknown;
    readonly onChange: (value: unknown) => void;
    readonly path: FormPath;
    /** The object the field is in, and a way to change it all at once (a command and its argument). */
    readonly scope: FormValue;
    readonly setScope: (value: Record<string, unknown>) => void;
    /** The form the field is in, for a renderer that shows some of its other fields its own way (a gauge's colors). */
    readonly form: Form;
    /** The form's own row for the field, for a renderer that only adds to it; a list's with items to start from. */
    readonly formRow: (start?: ListStart) => ReactNode;
}

/** Items an empty list offers to start from, all at once. */
export interface ListStart {
    readonly label: string;
    readonly items: readonly Record<string, unknown>[];
}

/** Rows a field draws its own way that mark themselves (several rows, each its own bar, TE-1): the form adds no mark around them. */
export function MarksItself({ children }: { children: ReactNode }) : ReactNode {
    return <>{children}</>;
}

/** Draws a field its own way, or returns undefined for the form's way (null: nothing). */
export type FieldRenderer = (props: FieldRenderProps) => ReactNode | undefined;

interface Context {
    readonly ask: FormAsk | undefined;
    readonly needs: SlotNeeds | undefined;
    /** The whole form's value, for the driver's questions. */
    readonly root: FormValue;
    readonly renderField: FieldRenderer | undefined;
    readonly describeField: FieldDescriber | undefined;
    readonly marks: FieldMarks | undefined;
    readonly sourcesApart: boolean;
    readonly layers: Layers;
    readonly opensPath: string | undefined;
}

/** Words a field its own way in a sub-form's summary (a tile's slot: what it reads), or returns undefined. */
export type FieldDescriber = (field: FormField, value: unknown) => string | undefined;

/**
 * Which fields the tile sets itself, and what the others come to (tile-editor.md TE-1, TE-2): a
 * field set gets a bar at its left; in a choice's list, the value it comes to where it is not set
 * says from where. Through sub-forms, by the field's path from the top form; not in a list's items,
 * a list being one value.
 */
export interface FieldMarks {
    isSet(path: FormPath) : boolean;
    /** What the field comes to where the tile does not set it, and where that comes from ("default", a style's name); undefined: the form's own default. */
    inherited(path: FormPath) : { value: unknown; source: string } | undefined;
}

/**
 * How a form with essential fields (marked `x-essential`) shows them (editor-usability.md EU-1 to
 * EU-4, EU-11): `closed`, first, with the others behind a row More options; `open`, first, with the
 * others after them in place (Advanced editing); `none`, in the form's own order.
 */
export type Layers = 'closed' | 'open' | 'none';

export interface FormViewProps {
    form: Form;
    value: FormValue;
    onChange: (value: Record<string, unknown>) => void;
    ask?: FormAsk | undefined;
    /** What the tile's slot needs: what fits comes first (T-10). */
    needs?: SlotNeeds | undefined;
    path?: FormPath;
    /** The whole form's value; this value when left out (the top form). */
    root?: FormValue;
    /** The values of the forms around this one, innermost last (for `../` dependencies). */
    parents?: readonly FormValue[];
    /** Draws fields of its own (spec §5.7: a tile's slots, icons, colors), at any depth. */
    renderField?: FieldRenderer | undefined;
    /** Words fields of its own in the summaries of sub-forms and list items. */
    describeField?: FieldDescriber | undefined;
    /** The way taken at first, where the value cannot tell (a table cell that will read, but does not yet). */
    initialWay?: number | undefined;
    /** Told the way chosen, which the value alone may not tell yet. */
    onWay?: ((way: number) => void) | undefined;
    /** Whether the choice of a way opens as the form appears: a new tile that asks for it first. */
    asksWayAtOnce?: boolean | undefined;
    /** The field to open as the form appears, by its path: the sub-forms it is in open too. */
    opensPath?: string | undefined;
    /** Which fields are set, and what the others come to (a tile's options); none: no marks. */
    marks?: FieldMarks | undefined;
    /** Only the fields this lets through, of a form drawn in more than one group (`FormGroups`). */
    fieldFilter?: ((field: FormField) => boolean) | undefined;
    /** Whether sub-forms and list items show their data sources in a group of their own (`FormGroups`): a tile's options. */
    sourcesApart?: boolean | undefined;
    /**
     * How a form with essential fields shows them: a tile's options in layers, `open` where Advanced
     * editing is on (EU-11). `FormGroups` takes `closed` unless told otherwise, `FormView` `none`.
     */
    layers?: Layers | undefined;
}

/** Whether a field names one of the tile's data sources (a slot, dashboard-editor spec §5.7). */
const isSource = (field: FormField) : boolean => field.schema.slot !== undefined;

/** Whether a field is a component the tile may have or not (a part: a value tile's gauge, its sparkline; tile-styles.md TY-2). */
const isPart = (field: FormField) : boolean => typeof field.schema['x-part'] === 'object' && field.schema['x-part'] !== null;

/** Whether a field is an optional group with a section of its own: a switch, and its fields in place (thermostat-tile.md TV-15). `FormGroups` draws it. */
const isSection = (field: FormField) : boolean => field.kind === 'group' && field.schema['x-section'] === true;

/** Whether a field is one of its form's essentials, shown before More options (editor-usability.md EU-2). */
const isEssential = (field: FormField) : boolean => field.schema['x-essential'] === true;

/**
 * The fields an essential shows in full (`x-shows`: Decimals shows the number format). The
 * essential carries their mark, so they do not mark More options as well.
 */
function shownByEssentials(fields: readonly FormField[]) : Set<string> {
    return new Set(
        fields.filter(isEssential).flatMap((field) => {
            const shows = field.schema['x-shows'];

            return typeof shows === 'string' ? [shows] : [];
        }),
    );
}

/** Whether the value sets any of these fields: by the tile's marks where it has them (TE-1), else by the value. */
function isAnySet(fields: readonly FormField[], value: FormValue, path: FormPath, marks: FieldMarks | undefined) : boolean {
    return fields.some((field) => (marks ? marks.isSet([...path, field.name]) : hasValue(value[field.name])));
}

/**
 * The fields that are not essential, behind a row of their own (editor-usability.md EU-4). It says
 * nothing of them, and carries the set mark where any is set, so nothing set is hidden (the owner,
 * 2026-12-15: "None" read as no options at all, and the names of those set as the only ones there are).
 */
export function MoreOptionsRow({ label = 'More options', isSet, isMarked, children }: { label?: string; isSet: boolean; isMarked: boolean; children: ReactNode }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const row = (
        <ScreenRow
            label={label}
            value=""
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={<Stack gap="6">{children}</Stack>}
        />
    );

    return isMarked ? <SetMark isSet={isSet}>{row}</SetMark> : row;
}

/**
 * A part in a group of its own (TE-8): a switch that turns it on and off (the owner, 2026-12-28:
 * one simple action, easy to find), and while it is on, its row, opening its
 * options; a section's fields right there. Turned off, it asks first where the tile has settings of
 * its own in it.
 */
function PartGroup({ part, ...props }: FormViewProps & { part: FormField }) : ReactNode {
    const { value, onChange, path = [], parents = [], marks } = props;
    const hasFieldsInPlace = isSection(part);
    const [isAsking, setAsking] = useState(false);
    const start = isRecord(part.schema['x-part']) ? part.schema['x-part'] : {};
    const own = value[part.name];
    const partPath = [...path, part.name];
    const given = marks?.inherited(partPath)?.value;
    const isOn = own !== undefined;
    const fields = part.kind === 'group' ? part.form.fields : [];
    // A section is the tile's own, whatever is in it: no style gives it, and it has no mark.
    const isSet = (field: string) : boolean => hasFieldsInPlace || (marks?.isSet([...partPath, field]) ?? true);
    const name = part.title.toLowerCase();
    const turn = (on: boolean) : void => onChange(withPart(value, part.name, on, start, given));

    return (
        <SettingsGroup title={part.title}>
            <SetMark isSet={marks !== undefined && !hasFieldsInPlace && isOn !== (given !== undefined)}>
                <ToggleRow
                    label={`Show the ${name}`}
                    detail={part.description}
                    // Off while it asks: else the browser's own checkbox stays off after Keep, and the next tap does nothing.
                    checked={isOn && !isAsking}
                    onChange={(on) => {
                        if (!on && losesSettings(fields, own, start, isSet)) {
                            setAsking(true);
                        } else {
                            turn(on);
                        }
                    }}
                />
            </SetMark>
            {isOn && part.kind === 'group' && hasFieldsInPlace ? (
                <FormView
                    {...props}
                    form={part.form}
                    value={isRecord(own) ? own : {}}
                    onChange={(next) => onChange({ ...value, [part.name]: next })}
                    path={partPath}
                    root={props.root ?? value}
                    parents={[...parents, value]}
                    initialWay={undefined}
                    layers="none"
                />
            ) : isOn ? <FormView {...props} fieldFilter={(field) => field.name === part.name} /> : null}
            {isAsking ? (
                <ConfirmDialog
                    message={`Remove the ${name}, with its settings?`}
                    confirm="Remove"
                    cancel="Keep"
                    onConfirm={() => {
                        turn(false);
                        setAsking(false);
                    }}
                    onCancel={() => setAsking(false)}
                />
            ) : null}
        </SettingsGroup>
    );
}

/**
 * A form in its groups, where `sourcesApart` (tile-editor.md TE-7, TE-8): its data sources first,
 * in a group of their own ("Data source", "Data sources"); then its other fields under `title`;
 * then each component it may have (a part) in a group of its own, under its name (the owner,
 * 2026-11-10: the data source is set apart from how the tile looks, and the sparkline and the
 * gauge are parts beside the value itself). A form with ways to
 * choose (a table cell's) stays one group, as its way decides its fields, with the way's sections
 * below it (a thermostat's mode).
 */
export function FormGroups({ title, ...props }: FormViewProps & { title?: string | undefined }) : ReactNode {
    const hasWays = (props.form.alternatives?.length ?? 0) > 1;
    const layers = props.layers ?? 'closed';
    const [way, setWay] = useState(props.initialWay);

    if (!props.sourcesApart || hasWays) {
        const sections = fieldsInPlay(props.form, props.value, way).filter(isSection);

        return (
            <>
                <SettingsGroup title={title}>
                    <FormView
                        {...props}
                        layers={layers}
                        onWay={(chosen) => {
                            setWay(chosen);
                            props.onWay?.(chosen);
                        }}
                    />
                </SettingsGroup>
                {sections.map((section) => <PartGroup key={section.name} {...props} part={section} />)}
            </>
        );
    }

    const sources = props.form.fields.filter(isSource);
    const partGroups = props.form.fields.filter(isPart).map((part) => <PartGroup key={part.name} {...props} layers={layers} part={part} />);
    const isOther = (field: FormField) : boolean => !isSource(field) && !isPart(field);
    const hasOthers = props.form.fields.some(isOther);
    const sourcesGroup = sources.length > 0 ? (
        <SettingsGroup title={sources.length > 1 ? 'Data sources' : 'Data source'}>
            <FormView {...props} layers={layers} fieldFilter={isSource} />
        </SettingsGroup>
    ) : null;

    // In layers: the data sources, then the type's essentials and More options, with the type's
    // other options, then each part in its group (EU-4, EU-6, EU-9). Open (Advanced editing,
    // EU-11), the same with the other options after the essentials.
    if (layers !== 'none' && props.form.fields.some((field) => isOther(field) && isEssential(field))) {
        const isBehind = (field: FormField) : boolean => isOther(field) && !isEssential(field);
        const behind = props.form.fields.filter(isBehind);
        const shownFirst = shownByEssentials(props.form.fields);
        const essentials = <FormView {...props} layers={layers} fieldFilter={(field) => isOther(field) && isEssential(field)} />;
        const others = behind.length > 0 ? <FormView {...props} layers={layers} fieldFilter={isBehind} /> : null;

        if (layers === 'open') {
            return (
                <>
                    {sourcesGroup}
                    <SettingsGroup title={title}>
                        {essentials}
                        {others}
                    </SettingsGroup>
                    {partGroups}
                </>
            );
        }

        return (
            <>
                {sourcesGroup}
                <SettingsGroup title={title}>
                    {essentials}
                    {others ? (
                        <MoreOptionsRow isSet={isAnySet(behind.filter((field) => !shownFirst.has(field.name)), props.value, props.path ?? [], props.marks)} isMarked={props.marks !== undefined}>
                            <SettingsGroup title={title}>{others}</SettingsGroup>
                        </MoreOptionsRow>
                    ) : null}
                </SettingsGroup>
                {partGroups}
            </>
        );
    }

    return (
        <>
            {sourcesGroup}
            {hasOthers ? (
                <SettingsGroup title={title}>
                    <FormView {...props} layers={layers} fieldFilter={isOther} />
                </SettingsGroup>
            ) : null}
            {partGroups}
        </>
    );
}

/** The form's rows: the way first if it has alternatives, then the fields in play. */
export function FormView(props: FormViewProps) : ReactNode {
    const { form, value, onChange, ask, needs, path = [], parents = [], renderField, describeField, initialWay, marks, fieldFilter, sourcesApart = false, layers = 'none' } = props;
    const root = props.root ?? value;
    const [way, setWay] = useState<number | undefined>(initialWay);
    // As the form was opened: a field whose dependencies differ from these was just chosen for (T-13).
    const [opened] = useState(value);
    const active = activeAlternative(form, value, way);
    const fields = fieldsInPlay(form, value, way);
    const context: Context = { ask, needs, root, renderField, describeField, marks, sourcesApart, layers, opensPath: props.opensPath };
    // Sections have a group of their own (`FormGroups`).
    const shown = fields.filter((field) => (fieldFilter ? fieldFilter(field) : !isSection(field)));
    // In layers (EU-4): the essentials, then the others behind More options, or after them where the
    // layers are open (EU-11); a form with ways splits after its Type. A filtered form is one of
    // `FormGroups`' groups, which split themselves.
    const isLayered = layers !== 'none' && !fieldFilter && shown.some(isEssential) && shown.some((field) => !isEssential(field));
    const behind: ReactNode[] = [];

    const rows: ReactNode[] = [];
    const alternatives = form.alternatives ?? [];
    if (alternatives.length > 1 && !fieldFilter) {
        rows.push(
            <ChoiceField
                key="#way"
                // "Type", not "Way", which says less (the owner, 2026-11-10).
                label="Type"
                options={alternatives.map((alternative, index) => ({ value: String(index), label: alternative.title, detail: alternative.description }))}
                value={active === undefined ? undefined : String(active)}
                onChange={(chosen) => {
                    const index = Number(chosen);
                    setWay(index);
                    props.onWay?.(index);
                    onChange(chooseAlternative(form, value, index));
                }}
                opensAtOnce={props.asksWayAtOnce ?? false}
            />,
        );
    }

    for (const field of shown) {
        const state = fieldState(field, fields, value, parents);
        if (state.status === 'hidden') {
            continue;
        }

        const target = isLayered && !isEssential(field) ? behind : rows;

        if (state.status === 'waiting') {
            target.push(<WaitingRow key={field.name} label={field.title} waitingFor={state.waitingFor} />);
            continue;
        }

        const fieldPath = [...path, field.name];
        const change = (fieldValue: unknown) : void => onChange(setField(form, value, field.name, fieldValue, way));
        const waitsOn = JSON.stringify(dependencyValues(field, value, parents));
        const formRow = (start?: ListStart) : ReactNode => (
            <FieldRow
                key={field.name}
                field={field}
                fieldValue={value[field.name]}
                waitsOn={waitsOn}
                askedWith={JSON.stringify(asksWith(field).map((name) => value[name]))}
                isNewlyWaitedOn={waitsOn !== JSON.stringify(dependencyValues(field, opened, parents))}
                isAsOpened={waitsOn === JSON.stringify(dependencyValues(field, opened, parents)) && value[field.name] === opened[field.name]}
                path={fieldPath}
                parents={[...parents, value]}
                context={context}
                onChange={change}
                listStart={start}
            />
        );
        const own = renderField?.({ field, value: value[field.name], onChange: change, path: fieldPath, scope: value, setScope: onChange, form, formRow });
        if (own !== undefined) {
            // A field drawn as nothing (one shown on another row, a gauge's colors) gets no mark: an empty one would draw a dividing line.
            const marksItself = isValidElement(own) && own.type === MarksItself;
            target.push(marks && own !== null && !marksItself ? <SetMark key={field.name} isSet={marks.isSet(fieldPath)}>{own}</SetMark> : <Fragment key={field.name}>{own}</Fragment>);
            continue;
        }

        target.push(marks ? <SetMark key={field.name} isSet={marks.isSet(fieldPath)}>{formRow()}</SetMark> : formRow());
    }

    if (behind.length > 0 && layers === 'open') {
        rows.push(...behind);
    } else if (behind.length > 0) {
        const shownFirst = shownByEssentials(shown);
        const others = shown.filter((field) => !isEssential(field) && !shownFirst.has(field.name));

        rows.push(
            <MoreOptionsRow key="#more" isSet={isAnySet(others, value, path, marks)} isMarked={marks !== undefined}>
                <SettingsGroup>{behind}</SettingsGroup>
            </MoreOptionsRow>,
        );
    }

    return <>{rows}</>;
}

interface FieldRowProps {
    field: FormField;
    fieldValue: unknown;
    /** The values the field waits on, as a key: its choices are asked again when they change. */
    waitsOn: string;
    /** The values its choices are asked with, as a key (`x-asksWith`): asked again when they change, which clears nothing. */
    askedWith?: string;
    /** Whether what the field waits on was chosen since the form opened (T-13). */
    isNewlyWaitedOn?: boolean;
    /** Whether the field and what it waits on are as they were when the form opened. */
    isAsOpened?: boolean;
    path: FormPath;
    /** The values of the forms around a sub-form of this field, innermost last. */
    parents: readonly FormValue[];
    context: Context;
    onChange: (value: unknown) => void;
    /** What an empty list offers to start from. */
    listStart?: ListStart | undefined;
}

function FieldRow(props: FieldRowProps) : ReactNode {
    const { field, fieldValue, path, context, onChange } = props;

    switch (field.kind) {
        case 'choice':
            if (field.isListed) {
                return <ListedChoice {...props} />;
            }

            return (
                <ChoiceField
                    label={field.title}
                    // Values may carry names (`x-labels`): "Next hours" for `short`.
                    options={(field.values ?? []).map((value) => ({ value, label: withSource(choiceLabels(field)[value] ?? value, value, field, path, context.marks) }))}
                    value={shown(fieldValue ?? field.defaultValue)}
                    onChange={(chosen) => onChange(typedValue(field, chosen))}
                    isOptional={canClear(field)}
                    noneLabel={noneLabelOf(field)}
                    placeholder={field.isRequired ? 'Choose…' : noneLabelOf(field)}
                    helper={field.description}
                />
            );
        case 'text': {
            // Values to pick, and one's own (number-fields.md NF-4, NF-5; issue #44).
            const suggestions = field.valueType === 'string' ? suggestionsFor(field.schema['x-suggest'], field.schema['x-labels']) : undefined;
            if (suggestions) {
                return (
                    <SuggestedTextRow
                        key={path.join('/')}
                        label={field.title}
                        detail={field.description}
                        value={shown(fieldValue)}
                        suggestions={suggestions}
                        isOptional={!field.isRequired}
                        // Empty, it says what that means: its standard, or what the schema says (`x-none`).
                        placeholder={field.isRequired ? 'Required' : field.defaultValue !== undefined && field.defaultValue !== '' ? `Standard (${suggestions.find((each) => each.value === String(field.defaultValue))?.label ?? String(field.defaultValue)})` : noneLabelOf(field)}
                        onChange={(typed) => onChange(typedValue(field, typed))}
                    />
                );
            }

            // A long text in a screen of its own (long-text.md LT-1, issue #42).
            if (field.valueType === 'string' && (field.schema['x-long'] === 'text' || field.schema['x-long'] === 'code')) {
                return (
                    <LongTextRow
                        key={path.join('/')}
                        label={field.title}
                        detail={field.description}
                        value={shown(fieldValue)}
                        isCode={field.schema['x-long'] === 'code'}
                        problemOf={textCheckOf(field, props.parents.at(-1))}
                        placeholder={field.isRequired ? 'Required' : noneLabelOf(field)}
                        onChange={(typed) => onChange(typedValue(field, typed))}
                    />
                );
            }

            return (
                <TextFieldRow
                    // By its place only: it shows a new value itself, and keeps the focus through an arrow's step.
                    key={path.join('/')}
                    label={field.title}
                    detail={field.description}
                    value={shown(fieldValue)}
                    type={field.valueType === 'number' ? 'number' : 'text'}
                    range={field.valueType === 'number' ? numberRangeOf(field.schema) : undefined}
                    placeholder={field.isRequired ? 'Required' : noneLabelOf(field)}
                    // A driver's own field (a topic, a sensor's name), not a title.
                    isTechnical={context.ask !== undefined}
                    onChange={(typed) => onChange(typedValue(field, typed))}
                />
            );
        }
        case 'toggle':
            return <ToggleRow label={field.title} detail={field.description} checked={isSwitchedOn(field, fieldValue)} onChange={(checked) => onChange(checked)} />;
        case 'group':
            return <GroupRow {...props} form={field.form} />;
        case 'list':
            return <ListRow {...props} item={field.item} itemTitle={field.itemTitle} />;
        case 'driverForm':
            return <DriverFormRow {...props} />;
        case 'json':
            return <JsonObjectRow label={field.title} detail={field.description} value={fieldValue} onChange={onChange} />;
        case 'fixed':
            return null;
    }
}

/** Whether a text is to be JSON (`x-jsonUnless`: not while another field of its object has a given value). */
function isJsonText(field: FormField, scope: FormValue | undefined) : boolean {
    const unless = field.schema['x-jsonUnless'];

    return isRecord(unless) && !Object.entries(unless).some(([name, value]) => scope?.[name] === value);
}

/** What checks a long text: JSON, with a number where a value goes (`{value}`); or a message, which needs a place for one (`x-takesValue`). */
function textCheckOf(field: FormField, scope: FormValue | undefined) : ((text: string) => string | undefined) | undefined {
    if (field.schema['x-takesValue'] === true) {
        return (text) => (text.trim() === '' ? undefined : messageProblem(text));
    }

    return isJsonText(field, scope) ? (text) => jsonProblem(jsonToCheck(text)) : undefined;
}

/**
 * A choice's label, and where the tile does not set the field, the source of the value it comes to
 * beside it: "Right top (standard)", "Left (Dial)" (tile-editor.md TE-2).
 */
function withSource(label: string, value: string, field: FormField, path: FormPath, marks: FieldMarks | undefined) : string {
    if (!marks) {
        return label;
    }

    const inherited = marks.inherited(path);
    const comesTo = inherited ? shown(inherited.value) : shown(field.defaultValue);

    return comesTo === value ? `${label} (${inherited?.source ?? 'standard'})` : label;
}

/**
 * What leaving a field out means, where the schema says (`x-none`: "The whole device" for a device's
 * value, which reads all of it); else "None".
 */
const noneLabelOf = (field: FormField) : string => (typeof field.schema['x-none'] === 'string' ? field.schema['x-none'] : 'None');

/** A field the driver lists: its choices asked when the row is drawn, and again when what it waits on changes. */
function ListedChoice({ field, fieldValue, waitsOn, askedWith = '', isNewlyWaitedOn = false, isAsOpened = true, path, context, onChange }: FieldRowProps) : ReactNode {
    const { ask, needs, root } = context;
    const askChoices = () : Promise<Choice[]> => (ask ? ask.choices(field, path, root) : Promise.resolve([]));
    const canType = typedExample(field) !== undefined;
    // A list that grows (an MQTT broker's topics) is asked for while it is shown, not as the row is drawn.
    const listening = growingNote(field);
    const [isShown, setShown] = useState(false);
    const [askedOnce, retry] = useAsk<Choice[]>(ask && listening === undefined ? `${path.join('/')}\u0000${waitsOn}\u0000${askedWith}` : undefined, askChoices);
    const askedAgain = useAskAgain(ask !== undefined && listening !== undefined && isShown, askChoices);
    const asked = listening === undefined ? askedOnce : askedAgain;
    // Counts the values cleared below, so that the one that fits is chosen after that too.
    const [clearedCount, setClearedCount] = useState(0);

    // A value kept when what it waits on was changed (`setField`, F-4) goes when the new choices come
    // without it. Not while it and what it waits on are as opened: a value that is just not there now
    // (a device offline) stays. Back on the device it opened with, another device's value goes too.
    useEffect(() => {
        if (asked?.status !== 'done' || isAsOpened || fieldValue === undefined) {
            return;
        }
        // One that may be typed is not in every list: it goes only for another topic that says what it has.
        if (canType && (!isNewlyWaitedOn || asked.value.length === 0)) {
            return;
        }
        if (!asked.value.some((choice) => choice.value === shown(fieldValue))) {
            onChange(undefined);
            setClearedCount((count) => count + 1);
        }
        // `asked` holds the choices for `waitsOn`; the rest is read as it is when they come.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked]);

    // The only choice there is, taken without asking (`x-onlyChoice`): the row is not shown then.
    const onlyChoice = takesOnlyChoice(field) && asked?.status === 'done' && asked.value.length === 1 ? asked.value[0] : undefined;
    const isTaken = takesOnlyChoice(field) && (!asked || asked.status === 'waiting' || (onlyChoice !== undefined && (fieldValue === undefined || fieldValue === typedValue(field, onlyChoice.value))));

    useEffect(() => {
        if (onlyChoice && fieldValue === undefined) {
            onChange(typedValue(field, onlyChoice.value));
        }
        // Once per answer; the rest is read as it is when it comes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked]);

    // Whether the source as it stands, with this field left out, is something the tile cannot show (a
    // status tile on a light read whole, the Mac's Hue check of 2026-11-03): then the field says so,
    // where T-13 chose nothing because more than one value fits.
    const [isUnfit, setUnfit] = useState(false);
    useEffect(() => {
        if (fieldValue !== undefined || field.isRequired || !needs || needs.gives.length === 0 || !ask?.describe || asked?.status !== 'done') {
            setUnfit(false);

            return undefined;
        }

        let isCurrent = true;
        ask.describe(root).then(
            ({ gives }) => {
                if (isCurrent) {
                    setUnfit(gives !== undefined && !needs.gives.includes(gives.kind));
                }
            },
            () => undefined,
        );

        return () => {
            isCurrent = false;
        };
        // What the source gives changes with the choices (`asked`) and this field's value.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked, fieldValue]);

    // The one value that fits, chosen for the user when the source as it stands does not fit (T-13):
    // once per answer to what the field waits on, so that a value the user puts back stays.
    useEffect(() => {
        const only = asked?.status === 'done' ? onlyFitting(asked.value, needs) : undefined;
        if (!only || !needs || !ask?.describe || !isNewlyWaitedOn || field.isRequired || fieldValue !== undefined) {
            return undefined;
        }

        let isCurrent = true;
        ask.describe(root).then(
            ({ gives }) => {
                // What cannot be judged fits, as a choice does (`fitsSlot`).
                if (isCurrent && gives !== undefined && !needs.gives.includes(gives.kind)) {
                    onChange(typedValue(field, only.value));
                }
            },
            () => {
                // What it gives as it stands is not known: the user chooses.
            },
        );

        return () => {
            isCurrent = false;
        };
        // `asked` holds the choices for `waitsOn`; the rest is read as it is when they come.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked, clearedCount]);

    if (isTaken) {
        return null;
    }

    return (
        <ChoiceField
            label={field.title}
            options={asked?.status === 'done' ? choiceOptions(asked.value, needs) : []}
            value={shown(fieldValue ?? field.defaultValue)}
            onChange={(chosen) => onChange(typedValue(field, chosen))}
            isOptional={canClear(field)}
            noneLabel={noneLabelOf(field)}
            placeholder={field.isRequired ? 'Choose…' : noneLabelOf(field)}
            helper={field.description}
            typedExample={typedExample(field)}
            onOpenChange={setShown}
            waiting={ask && (listening !== undefined ? asked?.status !== 'failed' : !asked || asked.status === 'waiting') ? (listening ?? 'Loading…') : undefined}
            failed={!ask ? { reason: "the connection isn't available", onRetry: retry } : asked?.status === 'failed' ? { reason: asked.reason, onRetry: retry } : undefined}
            filterFrom={FILTER_FROM}
            warning={isUnfit ? (noneLabelOf(field) === 'None' ? 'Choose one' : `Choose one: this tile can't show ${noneLabelOf(field).toLowerCase()}`) : undefined}
        />
    );
}

/** What a field is for, at the top of its screen. */
function About({ text }: { text: string | undefined }) : ReactNode {
    return text ? (
        <Text fontSize="sm" color="fg.muted" px="1">
            {text}
        </Text>
    ) : null;
}

/** A sub-form (F-1): a row with what is set inside, opening a screen with its fields. */
function GroupRow({ field, fieldValue, path, parents, context, onChange, form }: FieldRowProps & { form: Form }) : ReactNode {
    const [isOpen, setOpen] = useState(context.opensPath?.startsWith(`${path.join('/')}/`) ?? false);
    const value = isRecord(fieldValue) ? fieldValue : {};
    // A part whose last setting is cleared stays (a trend with nothing set is still a trend); only
    // its switch turns it off.
    const emptied = isPart(field) ? {} : undefined;
    const summary = isPart(field) && isStandard(form.fields, value) ? 'Standard' : summarize(form, value, context.describeField) || 'Not set';

    return (
        <ScreenRow
            label={isPart(field) ? `${field.title} options` : field.title}
            value={summary}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <About text={field.description} />
                    <FormGroups
                        form={form}
                        value={value}
                        onChange={(next) => onChange(Object.keys(next).length > 0 ? next : emptied)}
                        ask={context.ask}
                        needs={context.needs}
                        path={path}
                        root={context.root}
                        parents={parents}
                        renderField={context.renderField}
                        describeField={context.describeField}
                        marks={context.marks}
                        sourcesApart={context.sourcesApart}
                        layers={context.layers}
                    />
                    {/* An optional group is left out as a whole (F-1): its required fields could not be emptied one by one. A part's switch does that. */}
                    {!field.isRequired && !isPart(field) && fieldValue !== undefined ? (
                        <SettingsGroup>
                            <SettingsRow
                                icon="trash"
                                title="Remove"
                                color="#f87171"
                                opens={false}
                                onClick={() => {
                                    setOpen(false);
                                    onChange(undefined);
                                }}
                            />
                        </SettingsGroup>
                    ) : null}
                </Stack>
            }
        />
    );
}

const numberOrUndefined = (value: unknown) : number | undefined => (typeof value === 'number' ? value : undefined);

/** A number field's range, from its schema (issue #44): `minimum`, `maximum`, the bounds it excludes (`positive`), whole numbers. */
function numberRangeOf(schema: Readonly<Record<string, unknown>>) : NumberRange {
    return {
        min: numberOrUndefined(schema.minimum),
        max: numberOrUndefined(schema.maximum),
        above: numberOrUndefined(schema.exclusiveMinimum),
        below: numberOrUndefined(schema.exclusiveMaximum),
        isInteger: schema.type === 'integer',
    };
}

/** A list of sub-forms (F-2): a row with how many, opening a screen with the items, "Add", and each item's screen. */
function ListRow({ field, fieldValue, path, parents, context, onChange, item, itemTitle, listStart }: FieldRowProps & { item: Form; itemTitle: string }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const items = Array.isArray(fieldValue) ? fieldValue.map((each) => (isRecord(each) ? each : {})) : [];
    const write = (next: readonly Record<string, unknown>[]) : void => onChange(next.length > 0 ? next : undefined);
    const { moved, track, done } = useMovedItem();
    const unfinished = items.filter((each) => !isFinishedItem(item, each, parents, context)).length;

    return (
        <ScreenRow
            label={field.title}
            value={items.length === 0 ? 'None' : unfinished > 0 ? `${items.length} · ${unfinished} not finished` : `${items.length}`}
            valueColor={unfinished > 0 ? NOT_FINISHED_COLOR : undefined}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <About text={field.description} />
                    <SettingsGroup>
                        {items.map((each, index) => (
                            <ItemRow
                                key={index}
                                title={`${itemTitle} ${index + 1}`}
                                form={item}
                                value={each}
                                path={[...path, index]}
                                parents={parents}
                                context={context}
                                end={
                                    <MoveButtons
                                        label={`${itemTitle} ${index + 1}`}
                                        index={index}
                                        count={items.length}
                                        focus={moved?.index === index ? moved.by : undefined}
                                        onFocused={done}
                                        onMove={(by) => {
                                            write(movedBy(items, index, by));
                                            track(index, by);
                                        }}
                                    />
                                }
                                onChange={(next) => write(items.map((other, at) => (at === index ? next : other)))}
                                onRemove={() => write(items.filter((_, at) => at !== index))}
                            />
                        ))}
                        {items.length === 0 && listStart ? <SettingsRow icon="list" title={listStart.label} color="#7bcb55" opens={false} onClick={() => write(listStart.items)} /> : null}
                        <SettingsRow icon="plus" title={`Add ${itemTitle.toLowerCase()}`} color="#7bcb55" opens={false} onClick={() => write([...items, {}])} />
                    </SettingsGroup>
                </Stack>
            }
        />
    );
}

interface ItemRowProps {
    title: string;
    form: Form;
    value: Record<string, unknown>;
    path: FormPath;
    parents: readonly FormValue[];
    context: Context;
    /** Its arrows, beside the row (reordering.md RO-1). */
    end: ReactNode;
    onChange: (value: Record<string, unknown>) => void;
    onRemove: () => void;
}

/**
 * Whether a list's item has what it needs, in a form that a driver answers: a data source is taken
 * over only when it is complete, so an item that is not must show. A tile's options say it themselves.
 */
const isFinishedItem = (form: Form, value: FormValue, parents: readonly FormValue[], context: Context) : boolean => context.ask === undefined || isFormComplete(form, value, undefined, parents);

/** One item of a list: a row opening its screen, with its fields and removing it; moving it is on the row. */
function ItemRow({ title, form, value, path, parents, context, end, onChange, onRemove }: ItemRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const isFinished = isFinishedItem(form, value, parents, context);
    const words = summarize(form, value, context.describeField);

    return (
        <ScreenRow
            label={title}
            end={end}
            value={words === '' ? 'Not set' : isFinished ? words : `${words} · not finished`}
            valueColor={isFinished ? undefined : NOT_FINISHED_COLOR}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <FormGroups form={form} value={value} onChange={onChange} ask={context.ask} needs={context.needs} path={path} root={context.root} parents={parents} renderField={context.renderField} describeField={context.describeField} sourcesApart={context.sourcesApart} layers={context.layers} />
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

/** A sub-form the driver gives at run time (F-5): asked when its screen opens, and again when what it waits on changes. */
function DriverFormRow({ field, fieldValue, waitsOn, path, parents, context, onChange }: FieldRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const value = isRecord(fieldValue) ? fieldValue : {};

    // Its fields among those of the form around, where it has a few (`x-inline`): an address's placeholders.
    if (field.schema['x-inline'] === true) {
        return <DriverForm isInline path={path} waitsOn={waitsOn} value={value} parents={parents} context={context} onChange={(next) => onChange(Object.keys(next).length > 0 ? next : undefined)} />;
    }

    return (
        <ScreenRow
            label={field.title}
            value={Object.keys(value).length > 0 ? `${Object.keys(value).length} set` : 'Not set'}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <About text={field.description} />
                    <DriverForm path={path} waitsOn={waitsOn} value={value} parents={parents} context={context} onChange={(next) => onChange(Object.keys(next).length > 0 ? next : undefined)} />
                </Stack>
            }
        />
    );
}

function DriverForm({ isInline = false, path, waitsOn, value, parents, context, onChange }: { isInline?: boolean; path: FormPath; waitsOn: string; value: Record<string, unknown>; parents: readonly FormValue[]; context: Context; onChange: (value: Record<string, unknown>) => void }) : ReactNode {
    const { ask, root } = context;
    const [asked, retry] = useAsk<Record<string, unknown>>(ask ? `${path.join('/')}\u0000${waitsOn}` : undefined, () => (ask ? ask.form(path, root) : Promise.resolve({})));
    const form = useMemo(() => (asked?.status === 'done' ? readForm(asked.value) : undefined), [asked]);

    if (!asked || asked.status === 'waiting') {
        return <Waiting text="Loading…" />;
    }
    if (asked.status === 'failed') {
        return <Failed reason={asked.reason} onRetry={retry} />;
    }

    const fields = <FormView form={form ?? { fields: [] }} value={value} onChange={onChange} ask={ask} needs={context.needs} path={path} root={root} parents={parents} renderField={context.renderField} describeField={context.describeField} />;

    return isInline ? fields : <SettingsGroup>{fields}</SettingsGroup>;
}

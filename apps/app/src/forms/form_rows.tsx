import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Input, Spinner, Stack, Switch, Text, Textarea, chakra } from '@chakra-ui/react';
import { isPlainObject } from '@tilez/util';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { Failed, Waiting } from '../ui/asking.tsx';
import { ChromeDialog, useDialogScreen } from '../ui/chrome_dialog.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { TECHNICAL_FIELD } from './technical_field.ts';

// The rows of a form, as iOS draws them (the owner, 2026-10-16): one line each, with the label and
// what is set. `ScreenRow` opens a screen of its own, in the dialog's place (a stack, to any depth)
// or as a dialog outside one: the options of a choice, a sub-form, a list (spec §5.6).
// `ChoiceField` takes one value from a list: each option with its detail (a device's kind and
// room, an attribute's value; spec T-11), a filter when the list is long, sections ("Fits this
// tile", "Other"), and rows of their own at the end ("New connection…"). Not the platform's
// select: that shows no details, and it does not suit long lists.
//
// The rows belong in a `SettingsGroup`, beside the other fields of their form.

/**
 * A row with a bar at its left where `isSet`: the tile sets that value itself, rather than using
 * the default or what a style gives (tile-editor.md TE-1; the owner, 2026-11-10: a vertical bar
 * at the left, as in VS Code). Rows of several pieces (a color and its palette) keep the
 * group's dividing lines.
 */
export function SetMark({ isSet, children }: { isSet: boolean; children: ReactNode }) : ReactNode {
    return (
        <Box position="relative" data-set={isSet ? 'true' : undefined} css={{ '& > * + *:not([data-set-bar])': { borderTopWidth: '1px', borderColor: 'casa.groupDivider' } }}>
            {children}
            {isSet ? <Box data-set-bar aria-hidden position="absolute" left="0" top="2" bottom="2" width="3px" borderRightRadius="full" bg="tilez.fg" zIndex="1" pointerEvents="none" /> : null}
        </Box>
    );
}

const FieldRowButton = chakra('button', {
    base: {
        display: 'flex',
        alignItems: 'center',
        gap: '3',
        width: '100%',
        minH: '12',
        px: '4',
        py: '3',
        textAlign: 'start',
        cursor: 'pointer',
        _hover: { bg: 'bg.muted' },
        _disabled: { cursor: 'default', _hover: { bg: 'transparent' } },
    },
});

/** What the row says on the right, before its chevron. */
function RowValue({ children, color = 'fg.muted' }: { children: ReactNode; color?: string }) : ReactNode {
    return (
        <Box flex="1" minW="0" display="flex" justifyContent="flex-end" color={color}>
            {typeof children === 'string' ? <Text truncate>{children}</Text> : children}
        </Box>
    );
}

export interface ScreenRowProps {
    label: string;
    /** What is set, on the right. */
    value: ReactNode;
    /** The screen's title; the label when left out. */
    screenTitle?: string;
    isOpen: boolean;
    onOpen: () => void;
    onClose: () => void;
    /** The screen's content, drawn while it is open. */
    screen: ReactNode;
    isDisabled?: boolean;
    valueColor?: string | undefined;
    /** Beside the row's button, not in it: a list item's arrows (reordering.md RO-1). */
    end?: ReactNode;
}

/** A row that opens a screen of its own: in the dialog's stack, or as a dialog outside one. */
export function ScreenRow(props: ScreenRowProps) : ReactNode {
    const { label, value, screenTitle = label, isOpen, onOpen, onClose, screen, isDisabled = false, valueColor, end } = props;
    const { isInDialog, slot } = useDialogScreen(isOpen, screenTitle, onClose);

    let opened: ReactNode = null;
    if (isOpen) {
        if (isInDialog) {
            opened = slot ? createPortal(screen, slot) : null;
        } else {
            opened = (
                <ChromeDialog title={screenTitle} onClose={onClose} focusesField={false}>
                    {screen}
                </ChromeDialog>
            );
        }
    }

    const button = (
        <FieldRowButton type="button" aria-label={label} data-choice-field={label} disabled={isDisabled} onClick={onOpen} {...(end ? { flex: '1', minW: '0', width: 'auto' } : {})}>
            <Text fontWeight="medium" flex="none" color={isDisabled ? 'fg.muted' : undefined}>
                {label}
            </Text>
            <RowValue {...(valueColor ? { color: valueColor } : {})}>{value}</RowValue>
            {isDisabled ? null : <IconGlyph name="chevron-right" size={14} color="#71717a" />}
        </FieldRowButton>
    );

    return (
        <>
            {end ? (
                <Box display="flex" alignItems="center" pe="2">
                    {button}
                    {end}
                </Box>
            ) : (
                button
            )}
            {opened}
        </>
    );
}

/** A field that waits for others (spec F-4): grayed, saying what it waits for. */
export function WaitingRow({ label, waitingFor }: { label: string; waitingFor: readonly string[] }) : ReactNode {
    return (
        <Box display="flex" alignItems="center" gap="3" minH="12" px="4" py="3" data-choice-field={label} aria-disabled>
            <Text fontWeight="medium" flex="none" color="fg.muted">
                {label}
            </Text>
            <RowValue>{`Choose the ${waitingFor.map((title) => title.toLowerCase()).join(' and ')} first`}</RowValue>
        </Box>
    );
}

export interface ChoiceOption {
    readonly value: string;
    readonly label: string;
    readonly detail?: string | undefined;
    /** Choices with a section are shown under its title, in the order the sections first appear. */
    readonly section?: string | undefined;
}

/** A row after the choices that does something else than choose. */
export interface ChoiceExtra {
    readonly label: string;
    readonly onSelect: () => void;
    /** The screen stays open after it, for a row that changes the list. */
    readonly keepsOpen?: boolean;
}

export interface ChoiceFieldProps {
    label: string;
    options: readonly ChoiceOption[];
    value: string | undefined;
    onChange: (value: string | undefined) => void;
    /** What the field says before anything is chosen. */
    placeholder?: string;
    /** What the field is for, at the top of its screen. */
    helper?: ReactNode;
    /** Adds "None" at the top, which clears the value. */
    isOptional?: boolean;
    /** What that row says where clearing means something else than none: "Default (Right)". */
    noneLabel?: string;
    extras?: readonly ChoiceExtra[];
    /** Asking for the choices: the field waits, with this text. */
    waiting?: string | undefined;
    /** Asking failed: the field says so, and a tap asks again. */
    failed?: { reason: string; onRetry: () => void } | undefined;
    /** Lists longer than this get a filter. */
    filterFrom?: number;
    /** Said in orange in place of the placeholder while nothing is chosen: what is wrong with leaving it so. */
    warning?: string | undefined;
    /**
     * The value may also be typed, where the list may miss some: an example of one. The screen then
     * opens whether the choices are there or not, and says itself that they load, or failed.
     */
    typedExample?: string | undefined;
    /** Told when its screen opens and closes: for a list asked for only while it is shown. */
    onOpenChange?: (isOpen: boolean) => void;
    /** Its screen opens as the field appears: a new tile's first question, as the wizard asks it (dashboard-editor.md §5.5). */
    opensAtOnce?: boolean;
}

/** The options by section, in the order the sections first appear. */
function sectionsOf(options: readonly ChoiceOption[]) : [string | undefined, ChoiceOption[]][] {
    const sections = new Map<string | undefined, ChoiceOption[]>();
    for (const option of options) {
        sections.set(option.section, [...(sections.get(option.section) ?? []), option]);
    }

    return [...sections];
}

/** What was typed, as a choice of its own: undefined for nothing, or for what the list has already. */
export function typedChoice(typed: string, options: readonly ChoiceOption[]) : string | undefined {
    const text = typed.trim();

    return text === '' || options.some((option) => option.value === text) ? undefined : text;
}

/** What an option says under its name: its detail, and where it may also be typed, its value as one would type it (a path the driver names in words). */
export function optionDetail(option: ChoiceOption, canType: boolean) : string | undefined {
    return canType && option.label !== option.value ? [option.detail, option.value].filter((part) => part !== undefined && part !== '').join(' · ') : option.detail;
}

export function ChoiceField(props: ChoiceFieldProps) : ReactNode {
    const { label, options, value, onChange, placeholder = 'Choose…', helper, isOptional = false, noneLabel = 'None', extras = [], waiting, failed, filterFrom = 12, warning, opensAtOnce = false, typedExample, onOpenChange } = props;
    const canType = typedExample !== undefined;
    const [isOpen, setOpen] = useState(opensAtOnce);
    // What was typed since the screen opened; until then, a field that may be typed holds its value, to change or copy.
    const [typedText, setTypedText] = useState<string>();
    const filter = typedText ?? '';
    const chosen = options.find((option) => option.value === value);

    const open = () : void => {
        setOpen(true);
        onOpenChange?.(true);
    };
    const close = () : void => {
        setOpen(false);
        setTypedText(undefined);
        onOpenChange?.(false);
    };
    const choose = (next: string | undefined) : void => {
        onChange(next);
        close();
    };

    if (failed && !canType) {
        return (
            <FieldRowButton type="button" aria-label={label} data-choice-field={label} onClick={failed.onRetry}>
                {/* In full, on lines of its own: it may say what to do. */}
                <Box flex="1" minW="0" textAlign="start">
                    <Text fontWeight="medium">{label}</Text>
                    <Text fontSize="sm" color="#f87171" whiteSpace="normal" overflowWrap="anywhere">
                        {`Couldn't load the choices: ${failed.reason.replace(/\.$/, '')}. Tap to try again.`}
                    </Text>
                </Box>
            </FieldRowButton>
        );
    }

    // A value the list does not have (yet) is shown as it is.
    const face = waiting !== undefined && !canType ? (
        <Box display="inline-flex" alignItems="center" gap="2">
            <Spinner size="xs" />
            <Text truncate>{waiting}</Text>
        </Box>
    ) : chosen === undefined && value === undefined && warning !== undefined ? (
        <Text as="span" color="orange.300">
            {warning}
        </Text>
    ) : (chosen?.label ?? value ?? placeholder);

    const needle = filter.trim().toLowerCase();
    const shown = needle === '' ? options : options.filter((option) => `${option.label} ${optionDetail(option, canType) ?? ''}`.toLowerCase().includes(needle));
    const typed = canType ? typedChoice(filter, options) : undefined;
    // Said only where it is certain: not while a list loads, nor under what was typed.
    const hasNothing = shown.length === 0 && (!canType || (typed === undefined && waiting === undefined && !failed));
    const screen = (
        <Stack gap="4" role="listbox" aria-label={label}>
            {helper ? (
                <Text fontSize="sm" color="fg.muted" px="1">
                    {helper}
                </Text>
            ) : null}
            {canType ? (
                <Input
                    aria-label={`${label}: type or search`}
                    placeholder={`Type or search, such as ${typedExample}`}
                    {...TECHNICAL_FIELD}
                    value={typedText ?? value ?? ''}
                    // Selected at first, so that typing starts a new search; a second tap edits it.
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => setTypedText(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && filter.trim() !== '') {
                            choose(filter.trim());
                        }
                    }}
                />
            ) : options.length > filterFrom ? (
                <Input aria-label={`Filter ${label.toLowerCase()}`} placeholder="Search…" value={filter} onChange={(event) => setTypedText(event.target.value)} />
            ) : null}
            {typed !== undefined ? (
                <SettingsGroup>
                    <SettingsRow title={<Text as="span" color="tilez.fg">{`Use “${typed}”`}</Text>} opens={false} onClick={() => choose(typed)} />
                </SettingsGroup>
            ) : null}
            {/* Above the list, which may be long. */}
            {canType && failed ? <Failed reason={`The list could not be loaded: ${failed.reason}`} onRetry={failed.onRetry} /> : null}
            {canType && waiting !== undefined ? <Waiting text={waiting} /> : null}
            {isOptional && needle === '' ? (
                <SettingsGroup>
                    <SettingsRow title={<Text as="span" color="fg.muted">{noneLabel}</Text>} isCurrent={value === undefined} opens={false} onClick={() => choose(undefined)} />
                </SettingsGroup>
            ) : null}
            {sectionsOf(shown).map(([section, sectionOptions]) => (
                <SettingsGroup key={section ?? ''} title={section}>
                    {sectionOptions.map((option) => (
                        <SettingsRow key={option.value} title={option.label} detail={optionDetail(option, canType)} isCurrent={option.value === value} opens={false} wraps={canType} onClick={() => choose(option.value)} />
                    ))}
                </SettingsGroup>
            ))}
            {hasNothing || extras.length > 0 ? (
                <SettingsGroup>
                    {hasNothing ? <SettingsRow title={<Text as="span" color="fg.muted">{options.length === 0 ? 'Nothing to choose from' : 'Nothing matches'}</Text>} /> : null}
                    {extras.map((extra) => (
                        <SettingsRow
                            key={extra.label}
                            title={<Text as="span" color="tilez.fg">{extra.label}</Text>}
                            opens={false}
                            onClick={() => {
                                extra.onSelect();
                                if (!extra.keepsOpen) {
                                    close();
                                }
                            }}
                        />
                    ))}
                </SettingsGroup>
            ) : null}
        </Stack>
    );

    return <ScreenRow label={label} value={face} isOpen={isOpen} onOpen={open} onClose={close} screen={screen} isDisabled={waiting !== undefined && !canType} />;
}

/** What a number field takes (issue #44): its schema's bounds, and whether only whole numbers. */
export interface NumberRange {
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    /** A bound the value must stay above, or below (`positive`: more than 0). */
    readonly above?: number | undefined;
    readonly below?: number | undefined;
    readonly isInteger?: boolean | undefined;
}

/** The lowest and highest values a range takes; a bound it excludes is passed by one (more than 0: 1). */
export function rangeEnds(range: NumberRange) : { lowest?: number; highest?: number } {
    const lowest = range.min ?? (range.above === undefined ? undefined : range.above + 1);
    const highest = range.max ?? (range.below === undefined ? undefined : range.below - 1);

    return { ...(lowest === undefined ? {} : { lowest }), ...(highest === undefined ? {} : { highest }) };
}

/** `value` brought into `range` (the owner, #44: not refused), a whole number where it must be. */
export function intoRange(value: number, range: NumberRange) : number {
    const { lowest, highest } = rangeEnds(range);
    let result = range.isInteger ? Math.round(value) : value;
    // Past a bound it takes (at least 25), or at or past one it excludes (more than 0: 0.5 is in).
    const isLow = range.min !== undefined ? result < range.min : range.above !== undefined && result <= range.above;
    const isHigh = range.max !== undefined ? result > range.max : range.below !== undefined && result >= range.below;

    if (isLow && lowest !== undefined) {
        result = lowest;
    }

    if (isHigh && highest !== undefined) {
        result = highest;
    }

    return result;
}

/**
 * A field typed in beside its label (and what it is for, under the label), with a swatch of the
 * color typed, for a color. A typed value is kept on Enter or when the field loses the focus. A number's up and down arrows (or keys) change it at once, within its range (issue #44: the
 * arrows changed only the field, and a line width could go below 0). `onTyping` hears the text as it
 * is typed, for what must follow it at once.
 */
export function TextFieldRow(props: { label: string; detail?: string | undefined; value: string | undefined; type?: 'text' | 'number' | 'password'; range?: NumberRange | undefined; placeholder?: string | undefined; swatch?: string | undefined; isTechnical?: boolean; onChange: (value: string | undefined) => void; onTyping?: ((text: string) => void) | undefined }) : ReactNode {
    const { label, detail, value, type = 'text', range, placeholder, swatch, isTechnical = false, onChange, onTyping } = props;
    const [typed, setTyped] = useState(value ?? '');
    const isNumber = type === 'number';
    const ends = range ? rangeEnds(range) : {};

    // A value changed from elsewhere (a reset, an arrow's own change) is shown.
    useEffect(() => {
        setTyped(value ?? '');
    }, [value]);

    const use = (text: string) : void => {
        let trimmed = text.trim();

        if (isNumber && range && trimmed !== '' && Number.isFinite(Number(trimmed))) {
            const fitted = String(intoRange(Number(trimmed), range));

            if (fitted !== trimmed) {
                trimmed = fitted;
                setTyped(fitted);
            }
        }

        if (trimmed !== (value ?? '')) {
            onChange(trimmed === '' ? undefined : trimmed);
        }
    };

    return (
        <Box display="flex" alignItems="center" gap="3" minH="12" px="4" py="1.5">
            <Box flex="1" minW="0">
                <Text fontWeight="medium" truncate>
                    {label}
                </Text>
                {detail ? (
                    <Text fontSize="sm" color="fg.muted">
                        {detail}
                    </Text>
                ) : null}
            </Box>
            {swatch !== undefined ? <Box width="5" height="5" flex="none" borderRadius="sm" borderWidth="1px" borderColor="border" style={{ background: swatch }} data-swatch /> : null}
            <Input
                aria-label={label}
                width="40%"
                maxW="16rem"
                flex="none"
                size="sm"
                variant="flushed"
                textAlign="end"
                type={type}
                {...(isTechnical ? TECHNICAL_FIELD : {})}
                {...(isNumber ? { min: ends.lowest, max: ends.highest, step: range?.isInteger ? 1 : 'any' } : {})}
                placeholder={placeholder}
                value={typed}
                onChange={(event) => {
                    const text = event.target.value;
                    setTyped(text);
                    onTyping?.(text);

                    // An arrow's step has no input type; typing has one ("insertText", …) and waits.
                    if (isNumber && !(event.nativeEvent as InputEvent).inputType) {
                        use(text);
                    }
                }}
                onBlur={() => use(typed)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                        use(typed);
                    }
                }}
            />
        </Box>
    );
}

/** What is wrong with a text that is to be JSON; nothing with an empty one. */
export function jsonProblem(text: string) : string | undefined {
    if (text.trim() === '') {
        return undefined;
    }

    try {
        JSON.parse(text);

        return undefined;
    } catch (error) {
        // Not every browser says where.
        const place = /line (\d+) column (\d+)/.exec(error instanceof Error ? error.message : '');

        return place ? `This is not valid JSON: look at line ${place[1]}, position ${place[2]}.` : 'This is not valid JSON.';
    }
}

/**
 * A field for a long text, such as a query or a text tile's text (long-text.md LT-1, issue #42): the
 * row shows its first line, and a tap opens a screen with a box of several lines. What is typed is
 * kept when the box loses the focus and when the screen is left; Enter makes a new line.
 */
export function LongTextRow(props: { label: string; detail?: string | undefined; value: string | undefined; placeholder?: string | undefined; isCode?: boolean; problemOf?: ((text: string) => string | undefined) | undefined; onChange: (value: string | undefined) => void }) : ReactNode {
    const { label, detail, value, placeholder, isCode = false, problemOf, onChange } = props;
    const [isOpen, setOpen] = useState(false);
    const [typed, setTyped] = useState(value ?? '');
    const kept = useRef(value ?? '');
    const problem = problemOf?.(typed);
    const firstLine = (value ?? '').split('\n').find((line) => line.trim() !== '')?.trim();

    const keep = () : void => {
        const trimmed = typed.trim();

        if (trimmed !== kept.current) {
            kept.current = trimmed;
            onChange(trimmed === '' ? undefined : trimmed);
        }
    };

    return (
        <ScreenRow
            label={label}
            value={firstLine ?? (placeholder ?? 'None')}
            valueColor={problemOf?.(value ?? '') !== undefined ? 'fg.error' : undefined}
            isOpen={isOpen}
            onOpen={() => {
                setTyped(value ?? '');
                kept.current = value ?? '';
                setOpen(true);
            }}
            onClose={() => {
                keep();
                setOpen(false);
            }}
            screen={
                <Stack gap="2">
                    {detail ? (
                        <Text fontSize="sm" color="fg.muted" px="1">
                            {detail}
                        </Text>
                    ) : null}
                    <Textarea
                        aria-label={label}
                        autoFocus
                        autoresize
                        minH="10rem"
                        maxH="60vh"
                        fontFamily={isCode ? 'mono' : undefined}
                        {...(isCode ? TECHNICAL_FIELD : {})}
                        placeholder={placeholder}
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        onBlur={keep}
                    />
                    {problem !== undefined ? (
                        <Text fontSize="sm" color="fg.error" px="1">
                            {problem}
                        </Text>
                    ) : null}
                </Stack>
            }
        />
    );
}

const JsonObjectScreen = lazy(async () => ({ default: (await import('./json_object_screen.tsx')).JsonObjectScreen }));

/** A field's value as the JSON screen opens on it: an object written out, or the text typed before that was not one. */
const jsonTextOf = (value: unknown) : string => (value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 4));

/**
 * A field that is any object, edited as JSON (`x-json`; graph-tile.md GR-15): the row shows the
 * start of it, and a tap opens a screen with the JSON editor, which marks what is wrong as it is
 * typed. On leaving it, an object is kept; nothing typed, or `{}`, leaves the field out; a text
 * that is not an object is handed over as it is, which the tile's schema refuses, saying why,
 * until it is put right.
 */
export function JsonObjectRow(props: { label: string; detail?: string | undefined; value: unknown; onChange: (value: unknown) => void }) : ReactNode {
    const { label, detail, value, onChange } = props;
    const [isOpen, setOpen] = useState(false);
    const typed = useRef(jsonTextOf(value));
    const shownValue = value === undefined ? 'None' : typeof value === 'string' ? value : JSON.stringify(value);

    const keep = () : void => {
        const text = typed.current.trim();

        if (text === jsonTextOf(value).trim()) {
            return;
        }

        if (text === '') {
            onChange(undefined);
            return;
        }

        try {
            const parsed: unknown = JSON.parse(text);

            if (isPlainObject(parsed)) {
                onChange(Object.keys(parsed).length > 0 ? parsed : undefined);
                return;
            }
        } catch {
            // Not JSON: handed over as text below, for the form to refuse.
        }

        onChange(text);
    };

    return (
        <ScreenRow
            label={label}
            value={shownValue}
            valueColor={typeof value === 'string' ? 'fg.error' : undefined}
            isOpen={isOpen}
            onOpen={() => {
                typed.current = jsonTextOf(value);
                setOpen(true);
            }}
            onClose={() => {
                keep();
                setOpen(false);
            }}
            screen={
                <Suspense fallback={<Spinner size="sm" />}>
                    <JsonObjectScreen
                        detail={detail}
                        initialText={jsonTextOf(value)}
                        onChange={(text) => {
                            typed.current = text;
                        }}
                    />
                </Suspense>
            }
        />
    );
}

/** On or off beside its label (and what it is for, under the label). */
export function ToggleRow({ label, detail, checked, onChange }: { label: string; detail?: string | undefined; checked: boolean; onChange: (checked: boolean) => void }) : ReactNode {
    return (
        <Box display="flex" alignItems="center" gap="3" minH="12" px="4" py="1.5">
            <Box flex="1" minW="0">
                <Text fontWeight="medium" truncate>
                    {label}
                </Text>
                {detail ? (
                    <Text fontSize="sm" color="fg.muted">
                        {detail}
                    </Text>
                ) : null}
            </Box>
            <Switch.Root checked={checked} onCheckedChange={(details) => onChange(details.checked)}>
                <Switch.HiddenInput aria-label={label} />
                <Switch.Control />
            </Switch.Root>
        </Box>
    );
}

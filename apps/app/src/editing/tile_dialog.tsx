import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Box, Button, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { DriverCatalog } from '@tilez/driver-host';
import type { Form, FormField } from '@tilez/driver-sdk';
import { OWN_SPARKLINE_SOURCE, TAP_SOURCE, hasOwnTap, inheritedTileStyle, styleSourceOf, sourcesNamed, type Connection, type Dashboard, type GaugeStyle, type ScreenTile, type SlotNeeds, type TileOrigin, type TileStyle } from '@tilez/model';
import { GroupTileView, TileView, readingPoints, tileStyleOf, useTileEnvironment } from '@tilez/tiles';
import { ownHistoryOf } from '../data/data_sources.ts';
import { loadDrivers } from '../drivers/drivers.ts';
import { hubHistoryReads, NotLoggedWarning, useHubLogging, type HubLogging } from './hub_logging.tsx';
import { colorsUsedIn } from '../forms/color_fields.tsx';
import { ChoiceField, ScreenRow, SetMark } from '../forms/form_rows.tsx';
import { FormGroups, FormView } from '../forms/form_view.tsx';
import { SettingsGroup } from '../settings/settings_ui.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { IconGlyph, iconWords } from '../ui/icon_glyph.tsx';
import { IconSearch } from './edit_dialogs.tsx';
import { flowConnections } from './flow_connections.ts';
import { catalogEntry } from './tile_catalog.ts';
import { useAdvancedEditing } from './advanced_editing.ts';
import { useSourceWords } from './source_words.ts';
import { actionProblemOf, actionTapKindOf, firstSlotOf, flowSourceOf, newSourceName, optionsFormFor, shownSourcesOf, tapFormOf, tapKindOf, type ActionTapKind, type OptionsTile, type TapKind, type TileForms, type TileFormsAction } from './tile_forms.ts';
import { SaveStyleRow, StylePickerRow, UseForEveryRow } from './tile_style_picker.tsx';
import { TileStyleFields, shownStyleKeys } from './tile_style_fields.tsx';
import { styleSourceName, tileFieldDescriber, tileFieldMarks, tileFieldRenderer, type TileOptionsContext } from './tile_options.tsx';

// The tile's JSON (tile-json.md TJ-3): loaded when its screen opens, as it carries CodeMirror.
const TileJsonScreen = lazy(async () => ({ default: (await import('./tile_json_screen.tsx')).TileJsonScreen }));

// A tile's configuration (dashboard-editor spec §5, Phase 3 E6a to E6c): its title and title icon,
// its options as a form made from its schema (T-4, §5.7), each slot's data chosen on a screen of its
// own from a connection's driver (T-8 to T-11), lists of slots (graph series, table rows, T-6),
// a preview with live data (T-7), and what a tap on it does (tiles spec TA-6). Valid changes go
// into the working copy at once, so the preview and the screen behind show them; Cancel puts back
// the working copy as it was when the dialog opened; the cross and Escape ask first when there is
// something to lose (issue #34). A new tile opens on its first slot's data (the wizard). The forms'
// state is edit mode's (`tile_forms.ts`): each change is an action, written to the tile as it is then.

export interface TileDialogProps {
    shell: Bridge;
    dashboard: Dashboard;
    tile: ScreenTile;
    /** The tile's size on the screen, in pixels, for the previews of the styles to pick (tile-styles.md TY-5); unknown before the screen is laid out. */
    tileSize: { width: number; height: number } | undefined;
    /** The name of the screen the tile is on, which its tap does not offer. */
    screenName: string | undefined;
    /** Just added: the dialog starts on its data, and Cancel takes the tile away again. */
    isNew: boolean;
    /** Something to say about the tile first, such as that it was added over others on a full screen. */
    notice?: string | undefined;
    /** Whether the working copy differs from when the dialog opened: Cancel would throw something away. */
    hasChanges: boolean;
    /** The forms' state: the options as set, the sources chosen, the tap (`tile_forms.ts`). */
    forms: TileForms;
    /** A change of the forms, written to the tile as it is then. */
    onForms: (action: TileFormsAction) => void;
    /** A change of the tile itself (its title, its icon, its style), made from the tile as it is then. */
    onEditTile: (update: (tile: ScreenTile) => ScreenTile) => void;
    /** Where tiles the file does not have, or has otherwise, come from: for the tile's JSON (tile-json.md TJ-2). */
    origins: ReadonlyMap<string, TileOrigin>;
    /** The tile replaced by its JSON as typed (TJ-4); the forms start afresh. */
    onReplaceJson: (json: Readonly<Record<string, unknown>>) => void;
    /** A change of the dashboard's styles, with the tiles it changes (tile-styles.md TY-13, TY-15): a style picked, saved, renamed, deleted, or used for every tile of a type. */
    onChangeDashboard: (change: (dashboard: Dashboard) => Dashboard) => void;
    /** A style picked: it changes the tile's options under the forms, which start afresh (TY-13). */
    onStylePicked: () => void;
    onAddConnection: (name: string, connection: Connection) => void;
    onDone: () => void;
    onCancel: () => void;
}

const tileName = (tile: ScreenTile) : string => catalogEntry(tile.type).name.toLowerCase();

/** The tile with this title; none when it is empty. */
function withLabel(tile: ScreenTile, label: string) : ScreenTile {
    const { label: _label, ...rest } = tile;

    return label === '' ? (rest as ScreenTile) : { ...tile, label };
}

/** The tile with this title icon; none when none is given. */
function withTitleIcon(tile: ScreenTile, icon: string | undefined) : ScreenTile {
    const { titleIcon: _titleIcon, ...rest } = tile;

    return icon === undefined ? (rest as ScreenTile) : { ...tile, titleIcon: icon };
}

/** The tile with this style of its own; none when it sets nothing. */
function withStyle(tile: ScreenTile, style: TileStyle) : ScreenTile {
    const { style: _style, ...rest } = tile;

    return Object.keys(style).length > 0 ? { ...tile, style } : (rest as ScreenTile);
}

/** The tile with this gauge style, kept in its style but edited with its gauge (issue #24). */
function withGaugeStyle(tile: ScreenTile, gaugeStyle: GaugeStyle | undefined) : ScreenTile {
    const { gaugeStyle: _old, ...rest } = tile.style ?? {};

    return withStyle(tile, gaugeStyle === undefined ? rest : { ...rest, gaugeStyle });
}

export function TileDialog(props: TileDialogProps) : ReactNode {
    const { tile, isNew, hasChanges, forms, onEditTile, onDone, onCancel } = props;
    const [catalog, setCatalog] = useState<DriverCatalog>();
    const [isAskingDiscard, setAskingDiscard] = useState(false);
    // Advanced editing, a setting of this device (EU-10, EU-11): every layer open, the technical names shown.
    const advanced = useAdvancedEditing(props.shell);
    // A tap left unfinished does not hold up Done once its group is gone (a status tile given a command).
    const hasTapGroup = tile.type !== 'group' && !hasOwnTap(tile);
    // An action tile sends its command, goes to a screen or starts a flow (tiles.md TA-9, TA-10): what it does is chosen before Done.
    const actionKind = tile.type === 'action' ? actionTapKindOf(forms) : undefined;
    const actionProblem = tile.type === 'action' ? actionProblemOf(forms) : undefined;
    // The value a command needs, as its driver says (TA-11): an action tile's, and the tap's of another.
    const [actionValueProblem, setActionValueProblem] = useState<string>();
    const [tapValueProblem, setTapValueProblem] = useState<string>();
    const tapProblem = forms.tap.problem ?? (tapValueProblem === undefined ? undefined : `On a tap, ${tapValueProblem}`);
    const unfinished = forms.options.problem ?? actionProblem ?? actionValueProblem ?? (hasTapGroup || (actionKind !== undefined && actionKind !== 'command') ? tapProblem : undefined);
    // A new action tile asks first what a tap does (TA-9): its device is asked for once it is to send a command.
    const [isCommandPicked, setCommandPicked] = useState(false);
    // A new thermostat asks first which type it is (thermostat-tile.md TV-17), and then for that type's data.
    const [pickedWay, setPickedWay] = useState<number>();
    const asksWay = isNew && tile.type === 'thermostat' && pickedWay === undefined;
    const opensFirstSlot = tile.type === 'action' ? isCommandPicked : !asksWay;
    // The hub's logging (data-logging DL-25 to DL-29): what is ticked is logged on Done.
    const { hubLogging, logTicked } = useHubLogging(props.shell);
    const historyReads = hubLogging ? hubHistoryReads(props.dashboard, tile) : [];

    useEffect(() => {
        void loadDrivers(props.shell).then(setCatalog);
    }, [props.shell]);

    // The cross and Escape are easily hit by accident; Cancel is a choice and closes at once (the owner, #34).
    const leave = () : void => {
        if (isNew || hasChanges) {
            setAskingDiscard(true);
        } else {
            onCancel();
        }
    };

    return (
        <>
            <ChromeDialog
                title={isNew ? `New ${tileName(tile)} tile` : `Edit "${tile.label ?? tileName(tile)}"`}
                onClose={leave}
                focusesField={false}
                fillsPhone
                footer={
                    <>
                        {/* Beside the buttons, not among the rows: why Done waits is seen without scrolling. */}
                        <Text role="status" flex="1" minW="0" fontSize="sm" lineHeight="short" color="orange.fg" overflowWrap="anywhere">
                            {unfinished ? `Not finished: ${unfinished}` : null}
                        </Text>
                        <Button variant="outline" onClick={onCancel}>
                            Cancel
                        </Button>
                        <Button
                            colorPalette="tilez"
                            disabled={unfinished !== undefined}
                            onClick={() => {
                                logTicked(props.dashboard, tile);
                                onDone();
                            }}
                        >
                            Done
                        </Button>
                    </>
                }
            >
                <Stack gap="6">
                    {props.notice ? <ChromeNote status="warning" text={props.notice} /> : null}
                    <Preview tile={tile} />
                    <SettingsGroup title="Title">
                        <Box px="4" py="3">
                            <Input aria-label="Title" placeholder="No title" value={tile.label ?? ''} onChange={(event) => onEditTile((current) => withLabel(current, event.target.value))} />
                        </Box>
                        <TitleIconRow tile={tile} onPick={(icon) => onEditTile((current) => withTitleIcon(current, icon))} />
                    </SettingsGroup>
                    {/* Their rows keep what they show, so they start afresh with the forms: the JSON applied, a style picked (TJ-4, TY-13). */}
                    {tile.type === 'action' ? (
                        <ActionTapGroup key={`action-tap-${forms.starts}`} {...props} tile={tile} catalog={catalog} advanced={advanced} onCommandPicked={() => setCommandPicked(true)} />
                    ) : null}
                    {/* Started again once a new action tile is to send a command, or a new thermostat has its type, so that its data opens at once. */}
                    {tile.type === 'group' ? null : (
                        <OptionsForm
                            key={`options-${forms.starts}-${opensFirstSlot}`}
                            {...props}
                            tile={tile}
                            catalog={catalog}
                            hubLogging={hubLogging}
                            isFirstForm={forms.starts === 0}
                            advanced={advanced}
                            opensFirstSlot={opensFirstSlot}
                            asksWay={asksWay}
                            pickedWay={pickedWay}
                            // The first pick only: a type changed later opens nothing by itself.
                            onWay={(way) => setPickedWay((earlier) => earlier ?? way)}
                            onCommandProblem={setActionValueProblem}
                        />
                    )}
                    {tile.type === 'value' && tile.options.sparkline && !tile.options.sparkline.fromHub ? <EmptyTrendNote dashboard={props.dashboard} tile={tile} hasHub={hubLogging !== undefined} /> : null}
                    {hubLogging ? historyReads.map((read) => <NotLoggedWarning key={read.signature} hubLogging={hubLogging} signature={read.signature} what={read.what} />) : null}
                    {tile.type !== 'group' && hasTapGroup ? <TapGroup key={`tap-${forms.starts}`} {...props} tile={tile} catalog={catalog} advanced={advanced} onCommandProblem={setTapValueProblem} /> : null}
                    <TileStyleRow
                        key={`style-${forms.starts}`}
                        tile={tile}
                        dashboard={props.dashboard}
                        tileSize={props.tileSize}
                        onStyle={(style) => onEditTile((current) => withStyle(current, style))}
                        onChangeDashboard={props.onChangeDashboard}
                        onPicked={props.onStylePicked}
                    />
                    <AdvancedRow {...props} advanced={advanced} />
                </Stack>
            </ChromeDialog>
            {isAskingDiscard ? (
                <ConfirmDialog
                    title={isNew ? 'Discard the new tile?' : 'Discard the changes?'}
                    message={isNew ? 'The new tile is removed.' : 'Your changes to this tile are lost.'}
                    confirm="Discard"
                    cancel="Keep editing"
                    onConfirm={onCancel}
                    onCancel={() => setAskingDiscard(false)}
                />
            ) : null}
        </>
    );
}

/**
 * The tools for power users (editor-usability.md EU-7): the dialog's last row, opening the tile's
 * JSON (tile-json.md TJ-1), Save as style… (TY-9) and Use for every … tile (TY-15). Style and
 * Customize stay on the first screen.
 */
function AdvancedRow(props: TileDialogProps & { advanced: boolean }) : ReactNode {
    const { tile, dashboard, tileSize, onChangeDashboard, advanced } = props;
    const [isOpen, setOpen] = useState(false);

    // With Advanced editing, its tools in place, in their groups (EU-11).
    if (advanced) {
        return (
            <>
                <TileJsonRow {...props} />
                <SettingsGroup title="Advanced">
                    <SaveStyleRow tile={tile} dashboard={dashboard} tileSize={tileSize} onChangeDashboard={onChangeDashboard} />
                    <UseForEveryRow tile={tile} dashboard={dashboard} onChangeDashboard={onChangeDashboard} />
                </SettingsGroup>
            </>
        );
    }

    return (
        <SettingsGroup>
            <ScreenRow
                label="Advanced"
                value=""
                isOpen={isOpen}
                onOpen={() => setOpen(true)}
                onClose={() => setOpen(false)}
                screen={
                    <Stack gap="6">
                        <TileJsonRow {...props} />
                        <SettingsGroup>
                            <SaveStyleRow tile={tile} dashboard={dashboard} tileSize={tileSize} onChangeDashboard={onChangeDashboard} />
                            <UseForEveryRow tile={tile} dashboard={dashboard} onChangeDashboard={onChangeDashboard} />
                        </SettingsGroup>
                    </Stack>
                }
            />
        </SettingsGroup>
    );
}

/** The tile as JSON, for power users (tile-json.md TJ-1): under Advanced, in a group of its own, opening a screen. */
function TileJsonRow({ shell, dashboard, origins, tile, onReplaceJson }: Pick<TileDialogProps, 'shell' | 'dashboard' | 'origins' | 'tile' | 'onReplaceJson'>) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const [isDirty, setDirty] = useState(false);
    const [isAsking, setAsking] = useState(false);
    const close = () : void => {
        setOpen(false);
        setDirty(false);
        setAsking(false);
    };

    return (
        <SettingsGroup>
            <ScreenRow
                label="Edit as JSON"
                value=""
                isOpen={isOpen}
                onOpen={() => setOpen(true)}
                // Changes not applied are asked about first (TJ-4).
                onClose={() => (isDirty ? setAsking(true) : close())}
                screen={
                    <Suspense fallback={null}>
                        <TileJsonScreen
                            shell={shell}
                            dashboard={dashboard}
                            origins={origins}
                            tileId={tile.id}
                            onDirty={setDirty}
                            onApply={(json) => {
                                onReplaceJson(json);
                                close();
                            }}
                        />
                    </Suspense>
                }
            />
            {isAsking ? (
                <ConfirmDialog
                    title="Discard the JSON changes?"
                    message="What you typed here is not used."
                    confirm="Discard"
                    cancel="Keep editing"
                    onConfirm={close}
                    onCancel={() => setAsking(false)}
                />
            ) : null}
        </SettingsGroup>
    );
}

/**
 * A style to pick (tile-styles.md TY-6), then the tile's style (dashboard-editor spec §5.9, TS-4): a
 * row opening a screen of its own, with the preview.
 */
function TileStyleRow({ tile, dashboard, tileSize, onStyle, onChangeDashboard, onPicked }: Pick<TileDialogProps, 'tile' | 'dashboard' | 'tileSize' | 'onChangeDashboard'> & { onStyle: (style: TileStyle) => void; onPicked: () => void }) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const own = tile.style ?? {};
    // What its screen shows (tile-editor.md TE-5): the gauge's style is with the gauge (issue #24; the owner, 2026-11-10: a gauge's or a sparkline's style is not mixed with the tile's).
    const set = shownStyleKeys(own, false).length;
    const known = useMemo(() => colorsUsedIn(dashboard.screens), [dashboard.screens]);
    const typeName = catalogEntry(tile.type).name;
    const sourceOf = (key: keyof TileStyle) : string | undefined => {
        const entry = styleSourceOf(dashboard.tileStyles, tile, key);

        return entry ? styleSourceName(entry, typeName, true) : undefined;
    };

    return (
        <SettingsGroup>
            <SetMark isSet={tile.styleName !== undefined}>
                <StylePickerRow tile={tile} dashboard={dashboard} tileSize={tileSize} title={typeName} onChangeDashboard={onChangeDashboard} onPicked={onPicked} />
            </SetMark>
            <SetMark isSet={set > 0}>
                <ScreenRow
                    // "Customize" (the owner, 2026-11-10, tile-editor.md QE-3: "Tile style: 3 of its own" confused).
                    label="Customize"
                    value={set === 0 ? 'None' : set === 1 ? '1 change' : `${set} changes`}
                    isOpen={isOpen}
                    onOpen={() => setOpen(true)}
                    onClose={() => setOpen(false)}
                    screen={
                        <Stack gap="5">
                            <Preview tile={tile} />
                            <TileStyleFields
                                style={own}
                                sourceOf={sourceOf}
                                fallback={tileStyleOf(inheritedTileStyle(dashboard.tileStyles, tile), undefined)}
                                known={known}
                                hasText={tile.type !== 'group'}
                                hasValue={tile.type === 'value'}
                                hasContent={tile.type === 'value' || tile.type === 'light' || tile.type === 'switch'}
                                // A tile's gauge style is edited with its gauge (issue #24).
                                onChange={onStyle}
                            />
                        </Stack>
                    }
                />
            </SetMark>
        </SettingsGroup>
    );
}

/** The title icon, opening the icon search. */
function TitleIconRow({ tile, onPick }: { tile: ScreenTile; onPick: (icon: string | undefined) => void }) : ReactNode {
    const [isOpen, setOpen] = useState(false);

    return (
        <ScreenRow
            label="Title icon"
            value={
                tile.titleIcon ? (
                    <Box display="inline-flex" alignItems="center" gap="2">
                        <IconGlyph name={tile.titleIcon} size={18} color="#d4d4d8" />
                        <Text truncate>{iconWords(tile.titleIcon)}</Text>
                    </Box>
                ) : 'None'
            }
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <IconSearch
                    onPick={(name) => {
                        onPick(name);
                        setOpen(false);
                    }}
                />
            }
        />
    );
}

interface OptionsFormProps extends TileDialogProps {
    tile: OptionsTile;
    catalog: DriverCatalog | undefined;
    hubLogging: HubLogging | undefined;
    /** The dialog's first form, not one started afresh: a new tile's first slot opens at once only then. */
    isFirstForm: boolean;
    /** Advanced editing: the layers open on one page, and the technical names shown (EU-11). */
    advanced: boolean;
    /** Whether a new tile's first slot opens at once: a new action tile's only once it is to send a command (TA-9), a new thermostat's once it has its type. */
    opensFirstSlot: boolean;
    /** Whether the type is asked for at once: a new thermostat's (thermostat-tile.md TV-17). */
    asksWay: boolean;
    /** The type a new thermostat was given first: its options, still empty, do not tell. */
    pickedWay: number | undefined;
    onWay: (way: number) => void;
    /** What an action tile's command still needs (TA-11). */
    onCommandProblem: (problem: string | undefined) => void;
}

/**
 * The tile's options as a form (§5.7), from the forms' state: only valid options reach the tile,
 * with the sources they name. A source an edit left unused goes; one the dialog never touched stays,
 * whatever names it.
 */
function OptionsForm({ shell, dashboard, tile, isNew, forms, onForms, onEditTile, onAddConnection, catalog, hubLogging, isFirstForm, advanced, opensFirstSlot, asksWay, pickedWay, onWay, onCommandProblem }: OptionsFormProps) : ReactNode {
    const type = tile.type;
    const { value, chosen } = forms.options;
    const marks = useMemo(() => tileFieldMarks(dashboard, tile, catalogEntry(type).name), [dashboard, tile, type]);
    const inheritedStyle = inheritedTileStyle(dashboard.tileStyles, tile);
    // The first slot to fill opens at once for a new tile (the wizard), and only once.
    const [hasOpenedFirst, setOpenedFirst] = useState(false);
    const opensFirst = isNew && opensFirstSlot && !hasOpenedFirst ? firstSlotOf(type, pickedWay) : undefined;

    // The sources' words, for the summaries of the groups and lists they are in (EU-30).
    const sources = shownSourcesOf(tile, forms);
    useSourceWords(Object.values(sources), catalog, dashboard.connections);

    const context: TileOptionsContext = {
        shell,
        dashboard,
        catalog,
        sources,
        setSource: (name, source) => onForms({ kind: 'source', name, source }),
        commit: () => onForms({ kind: 'commit' }),
        sourceDescribed: (described) => onForms({ kind: 'described', described }),
        newSourceName: (path) => newSourceName(path, new Set([...Object.keys(chosen), ...sourcesNamed(type, value)])),
        onAddConnection,
        onCommandProblem,
        opensFirst,
        opensFirstScreen: isFirstForm,
        onFirstOpened: () => setOpenedFirst(true),
        hubLogging,
        knownColors: colorsUsedIn(dashboard.screens),
        tileStyle: tile.style,
        inheritedStyle,
        marks,
        advanced,
        gaugeStyle: {
            fallback: tileStyleOf(inheritedStyle, undefined).gaugeStyle,
            // Kept in the tile's style, edited with its gauge (issue #24).
            set: (gaugeStyle) => onEditTile((current) => withGaugeStyle(current, gaugeStyle)),
        },
    };

    return (
        <>
            {/* An action tile that starts a flow (tiles.md TA-10): the flow is its data source. */}
            {type === 'action' && actionTapKindOf(forms) === 'flow' ? (
                <SettingsGroup title="Data source">
                    <FlowRow context={context} tile={tile} forms={forms} onForms={onForms} />
                </SettingsGroup>
            ) : null}
            <FormGroups
                title={catalogEntry(type).name}
                form={optionsFormFor(type, forms, ownHistoryOf(dashboard, tile) !== undefined)}
                value={value}
                onChange={(next) => onForms({ kind: 'options', value: next })}
                renderField={tileFieldRenderer(context)}
                describeField={tileFieldDescriber(context)}
                marks={marks}
                sourcesApart
                layers={advanced ? 'open' : 'closed'}
                // Not on a form started afresh, whose options may be of the other type by then.
                initialWay={isFirstForm ? pickedWay : undefined}
                asksWayAtOnce={isFirstForm && asksWay}
                onWay={onWay}
                // The temperature of separate values is on a screen of its own, which opens too.
                opensPath={isFirstForm && pickedWay !== undefined ? opensFirst : undefined}
            />
        </>
    );
}

const TAP_KINDS: readonly { readonly value: TapKind; readonly label: string }[] = [
    { value: 'none', label: 'Nothing' },
    { value: 'screen', label: 'Go to a screen' },
    { value: 'command', label: 'Send a command' },
    { value: 'flow', label: 'Start a flow' },
];

/** What a tap can do here: starting a flow only with a connection that has flows, or where the tile does already (TA-10). */
function tapKindsFor<K extends string>(kinds: readonly { readonly value: K; readonly label: string }[], kind: K, dashboard: Dashboard, catalog: DriverCatalog | undefined) : readonly { readonly value: K; readonly label: string }[] {
    return kind === 'flow' || flowConnections(dashboard, catalog).length > 0 ? kinds : kinds.filter((each) => each.value !== 'flow');
}

interface TapGroupProps extends TileDialogProps {
    tile: OptionsTile;
    catalog: DriverCatalog | undefined;
    advanced: boolean;
}

/**
 * What a tap on the tile does (tiles spec TA-6): nothing, go to one of the other screens, start a flow
 * (TA-10), or send a command, chosen as an action tile's (its device, command and argument). The forms' state keeps the
 * tap while it is not finished; the tile gets it once it is. The command's data source is the tap's
 * own: changing the kind, or Nothing, takes it away.
 */
function TapGroup({ shell, dashboard, tile, screenName, forms, onForms, onAddConnection, catalog, advanced, onCommandProblem }: TapGroupProps & { onCommandProblem: (problem: string | undefined) => void }) : ReactNode {
    const { value, own } = forms.tap;
    const change = (next: Readonly<Record<string, unknown>> | undefined) : void => onForms({ kind: 'tap', value: next });
    const inheritedStyle = inheritedTileStyle(dashboard.tileStyles, tile);
    const context: TileOptionsContext = {
        shell,
        dashboard,
        catalog,
        sources: { ...tile.dataSources, ...(own ? { [own.name]: own.source } : {}) },
        setSource: (name, source) => onForms({ kind: 'tapSource', name, source }),
        commit: () => onForms({ kind: 'tapCommit' }),
        // A tap's command fills nothing beside it, and names no tile.
        sourceDescribed: () => {},
        newSourceName: () => newSourceName([TAP_SOURCE], new Set(Object.keys(tile.dataSources))),
        onAddConnection,
        onCommandProblem,
        opensFirst: undefined,
        knownColors: colorsUsedIn(dashboard.screens),
        tileStyle: tile.style,
        inheritedStyle,
        gaugeStyle: { fallback: tileStyleOf(inheritedStyle, undefined).gaugeStyle, set: () => {} },
        advanced,
    };
    const kind = tapKindOf(forms.tap);
    const screen = typeof value?.screen === 'string' ? value.screen : undefined;

    return (
        <Stack gap="3">
            <SettingsGroup title="Tap">
                <ChoiceField
                    label="When tapped"
                    options={tapKindsFor(TAP_KINDS, kind, dashboard, catalog)}
                    value={kind}
                    onChange={(picked) => onForms({ kind: 'tapKind', tapKind: TAP_KINDS.find((each) => each.value === picked)?.value ?? 'none' })}
                    helper="In edit mode, a tap selects the tile instead."
                />
                {kind === 'screen' ? <TapScreenField dashboard={dashboard} screenName={screenName} screen={screen} onPick={(picked) => change(screenTap(picked))} /> : null}
                {kind === 'flow' ? <FlowRow context={context} tile={tile} forms={forms} onForms={onForms} /> : null}
                {kind === 'command' ? (
                    <FormView form={tapFormOf()} value={value ?? {}} onChange={change} renderField={tileFieldRenderer(context)} describeField={tileFieldDescriber(context)} />
                ) : null}
            </SettingsGroup>
            <MissingScreenNote dashboard={dashboard} screen={kind === 'screen' ? screen : undefined} />
        </Stack>
    );
}

const ACTION_TAP_KINDS: readonly { readonly value: ActionTapKind; readonly label: string }[] = [
    { value: 'command', label: 'Send a command' },
    { value: 'screen', label: 'Go to a screen' },
    { value: 'flow', label: 'Start a flow' },
];

interface ActionTapGroupProps extends TapGroupProps {
    /** "Send a command" was picked: a new tile's device is asked for next. */
    onCommandPicked: () => void;
}

/**
 * What a tap on an action tile does (tiles spec TA-9): send its command, chosen in its options below,
 * go to one of the other screens, or start a flow (TA-10), which take its command and its device away.
 * A new action tile asks this first (the owner, 2026-12-19), and then for its device, screen or flow.
 */
function ActionTapGroup({ dashboard, catalog, screenName, isNew, forms, onForms, onCommandPicked }: ActionTapGroupProps) : ReactNode {
    const kind = actionTapKindOf(forms);
    const screen = typeof forms.tap.value?.screen === 'string' ? forms.tap.value.screen : undefined;
    const [isScreenPicked, setScreenPicked] = useState(false);

    const pick = (picked: string | undefined) : void => {
        const tapKind = ACTION_TAP_KINDS.find((each) => each.value === picked)?.value ?? 'command';

        onForms({ kind: 'actionTap', tapKind });
        setScreenPicked(tapKind === 'screen');

        if (tapKind === 'command') {
            onCommandPicked();
        }
    };

    return (
        <Stack gap="3">
            <SettingsGroup title="Tap">
                <ChoiceField
                    label="When tapped"
                    options={tapKindsFor(ACTION_TAP_KINDS, kind, dashboard, catalog)}
                    value={kind}
                    onChange={pick}
                    helper="In edit mode, a tap selects the tile instead."
                    opensAtOnce={isNew && forms.starts === 0}
                />
                {kind === 'screen' ? (
                    <TapScreenField dashboard={dashboard} screenName={screenName} screen={screen} opensAtOnce={isScreenPicked} onPick={(picked) => onForms({ kind: 'tap', value: screenTap(picked) })} />
                ) : null}
            </SettingsGroup>
            <MissingScreenNote dashboard={dashboard} screen={kind === 'screen' ? screen : undefined} />
        </Stack>
    );
}

const FLOW_NEEDS: SlotNeeds = { gives: [], starts: true, label: 'Flow' };

/** The flow a tap starts as a slot of the forms: drawn and chosen as every data source is. */
const FLOW_FIELD: FormField = { kind: 'text', valueType: 'string', name: 'source', title: FLOW_NEEDS.label, isRequired: true, dependsOn: [], schema: { slot: FLOW_NEEDS } };
const FLOW_FORM: Form = { fields: [FLOW_FIELD] };

interface FlowRowProps extends Pick<TileDialogProps, 'forms' | 'onForms'> {
    context: TileOptionsContext;
    tile: OptionsTile;
}

/**
 * The flow a tap starts (tiles spec TA-10): its connection and the flow, on a data source's screen,
 * which opens as the row appears with none chosen: just after "Start a flow" was picked.
 */
function FlowRow({ context, tile, forms, onForms }: FlowRowProps) : ReactNode {
    const chosen = flowSourceOf(tile.type, forms);
    const renderField = tileFieldRenderer({
        ...context,
        sources: chosen ? { [chosen.name]: chosen.source } : {},
        // The forms' state writes the source, its name and the command at once.
        setSource: (_name, source) => onForms({ kind: 'tapFlow', source }),
        commit: () => {},
        opensFirst: chosen === undefined && forms.starts === 0 ? FLOW_FIELD.name : undefined,
        opensFirstScreen: true,
    });

    return <FormView form={FLOW_FORM} value={{ source: chosen?.name }} onChange={() => {}} renderField={renderField} />;
}

/** A tap that goes to `screen`, or one still waiting for it. */
const screenTap = (screen: string | undefined) : Readonly<Record<string, unknown>> => (screen === undefined ? { kind: 'screen' } : { kind: 'screen', screen });

interface TapScreenFieldProps {
    dashboard: Dashboard;
    /** The tile's own screen, which a tap does not go to. */
    screenName: string | undefined;
    screen: string | undefined;
    /** Its list opens as it appears: just after "Go to a screen" was picked. */
    opensAtOnce?: boolean;
    onPick: (screen: string | undefined) => void;
}

/** The screen a tap goes to (TA-6): one of the dashboard's others, by name with its number. */
function TapScreenField({ dashboard, screenName, screen, opensAtOnce = false, onPick }: TapScreenFieldProps) : ReactNode {
    const others = dashboard.screens.map((each, index) => ({ name: each.name, index })).filter((each) => each.name !== screenName);

    return (
        <ChoiceField
            label="Screen"
            options={others.map((each) => ({ value: each.name, label: each.name, detail: `Screen ${each.index + 1}` }))}
            value={screen}
            onChange={onPick}
            placeholder={others.length === 0 ? 'No other screen yet' : 'Choose…'}
            opensAtOnce={opensAtOnce}
        />
    );
}

/** A tap's screen that the dashboard does not have (TA-5): a tap then does nothing. */
function MissingScreenNote({ dashboard, screen }: { dashboard: Dashboard; screen: string | undefined }) : ReactNode {
    if (screen === undefined || dashboard.screens.some((each) => each.name === screen)) {
        return null;
    }

    return <ChromeNote status="warning" text={`There is no screen "${screen}", so a tap does nothing. Choose another screen.`} />;
}

/** The tile as it looks, at about the size it has on the screen, with live data (T-7); it takes no taps, which would act on the device. */
/**
 * Why a trend is empty (tiles.md SP-15), once its readings are in: its data source gives only the
 * value now, or its connection has fewer than two readings in the period.
 */
function EmptyTrendNote({ dashboard, tile, hasHub }: { dashboard: Dashboard; tile: Extract<ScreenTile, { type: 'value' }>; hasHub: boolean }) : ReactNode {
    const environment = useTileEnvironment();
    const isAsked = ownHistoryOf(dashboard, tile) !== undefined;
    const readings = environment.useReadings(tile, isAsked ? OWN_SPARKLINE_SOURCE : (tile.options.sparkline?.source ?? tile.options.source));

    // Undefined: not in yet. Null: the connection has none, which says something of a history only.
    const isKnown = isAsked ? readings !== undefined : Boolean(readings);

    // Two readings make a line (SP-3).
    if (!isKnown || readingPoints(readings).length > 1) {
        return null;
    }

    const text = isAsked
        ? 'The trend is empty: there are not enough readings in its period. Choose a longer Period in Trend options.'
        : `The trend is empty: its data source has no history, only the value now. In Trend options, choose a data source with a history${hasHub ? ', or turn on From the hub' : ''}.`;

    return <ChromeNote status="warning" text={text} />;
}

function Preview({ tile }: { tile: ScreenTile }) : ReactNode {
    const ratio = Math.min(1.2, Math.max(0.5, tile.layout.height / tile.layout.width));
    const width = 180;

    return (
        // `inert`: it shows the tile, it does not switch a light (a light's chip in it would open its card).
        <Box alignSelf="center" width={`${width}px`} height={`${Math.round(width * ratio)}px`} position="relative" pointerEvents="none" inert data-preview>
            {tile.type === 'group' ? <GroupTileView group={tile} /> : <TileView tile={tile} />}
        </Box>
    );
}

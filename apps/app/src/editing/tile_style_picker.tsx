import { useMemo, useState, type ReactNode } from 'react';
import { Box, Button, Checkbox, HStack, Input, Stack, Text } from '@chakra-ui/react';
import {
    STYLE_SHAPE_RATIOS,
    deleteStyle,
    givenStyle,
    inheritedTileStyle,
    isBuiltInStyleName,
    nearestStyleShape,
    ownLookValues,
    partsAddedForEvery,
    partsRemovedBy,
    pickStyle,
    renameStyle,
    replacesOwn,
    saveAsStyle,
    stylePresetsFor,
    stylesFor,
    tileStyleJsonSchema,
    tilesFollowing,
    useForEveryTile,
    withTile,
    withTileStyles,
    type Dashboard,
    type Grid,
    type OfferedStyle,
    type OwnLookValue,
    type ScreenTile,
    type StyleEntry,
    type StyleShape,
} from '@tilez/model';
import { choiceLabels, readForm, type Form, type FormField } from '@tilez/driver-sdk';
import { CanvasMagnificationContext, GRADIENT_NAMES, GroupTileView, TileEnvironmentContext, TileView, previewTileOf, sampleEnvironment, useTileEnvironment } from '@tilez/tiles';
import { colorWords, gradientWords } from '../forms/color_fields.tsx';
import { ChoiceField, ScreenRow } from '../forms/form_rows.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { tileRect, type GridGeometry } from '../screens/grid.ts';
import { useStyleLibrary, type StyleLibraryState } from '../data/style_library.ts';
import { Working } from '../drivers/setup/steps.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { iconWords } from '../ui/icon_glyph.tsx';
import { useElementSize } from '../ui/use_element_size.ts';
import { GAUGE_STYLE_NAMES } from './gauge_style_picker.tsx';
import { optionsFormOf } from './tile_forms.ts';
import { newTileOf, type NewTileStyle } from './dashboard_edits.ts';
import { catalogEntry, defaultSpan, spanForShape, type CatalogType } from './tile_catalog.ts';

// Styles to pick (tile-styles.md): a grid of the styles for the tile's type (TY-1), each drawn as
// the tile with that style, at its size on the screen, with its live data or sample data (TY-5).
// It is used two ways (TY-6): the row "Style" in a tile's dialog, where picking over a look of the
// tile's own asks first (TY-3) and a style made for another shape says so (TY-10); and the step
// "Style" when adding a tile, each style at its own shape, which gives the new tile its size
// (TY-10). A type no style is for has neither. The user's own styles are saved from a tile ("Save
// as style…") and renamed or deleted under the grid (TY-9).

type Preset = OfferedStyle;

interface Size {
    width: number;
    height: number;
}

/** A style in a grid, drawn as `tile` at `size`; `mark` says something more under its name. */
interface GridItem {
    readonly key: string;
    readonly name: string;
    readonly tile: ScreenTile;
    readonly size: Size;
    readonly mark?: string | undefined;
}

// "Standard" (the owner, 2026-11-10, tile-editor.md QE-3: "The dashboard's" and "Its own" confused): no named style, the dashboard's styles only.
const DASHBOARDS = { key: 'dashboard', name: 'Standard' } as const;

/** The shapes of a preview's area, width over height: from a little taller than square to wide. */
const PREVIEW_RATIO = { min: 0.75, max: 2 } as const;

const keyOf = (preset: Preset) : string => preset.id ?? `own:${preset.name}`;

/** Whether a style styles the caption: then its preview shows a sample one (TY-5). */
const stylesCaption = (preset: Preset | undefined) : boolean => ['captionColor', 'captionSize', 'captionAlign'].some((key) => preset?.style[key as keyof Preset['style']] !== undefined);

/**
 * `tile` given `preset`, as its preview shows it (TY-5): its tile style as the dashboard's styles
 * then give it, written into it, since the style may not be in the dashboard yet (TY-13); the type's
 * name as the title where it has none.
 */
function previewOf(list: readonly StyleEntry[] | undefined, tile: ScreenTile, preset: Preset | undefined, title: string) : ScreenTile {
    const picked = pickStyle(list, tile, preset);
    const styled = { ...picked.tile, style: { ...inheritedTileStyle(picked.list, picked.tile), ...(picked.tile.style ?? {}) } } as ScreenTile;

    if (styled.type === 'group') {
        return { ...styled, label: styled.label ?? title };
    }

    return previewTileOf(styled, title, stylesCaption(preset));
}

/** What a style would throw away of `tile`: its own style, options it set, or a part it takes away (TY-2, TY-13); nothing to ask about otherwise. */
function lossOf(list: readonly StyleEntry[] | undefined, tile: ScreenTile, preset: Preset | undefined) : string | undefined {
    const removed = partsRemovedBy(list, tile, preset);
    const isOwn = replacesOwn(list, tile, preset);
    if (removed.length > 0) {
        return `The tile loses its ${removed.map((part) => (part === 'sparkline' ? 'trend' : part)).join(' and ')}${removed.includes('gauge') ? ' (with its range and thresholds)' : ''}${isOwn ? ' and its own changes to how it looks' : ''}.`;
    }

    return isOwn ? "This replaces the tile's own changes to how it looks." : undefined;
}

/** The styles to pick from for a tile of `type`: the built-in ones, then the dashboard's named ones (TY-9, TY-11). */
const presetsOf = (type: ScreenTile['type'], dashboard: Dashboard) : Preset[] => stylePresetsFor(type, dashboard.tileStyles);

const sameName = (a: string, b: string) : boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The styles to pick for a tile of `type`: the dashboard's and the app's, and the library's after
 * them. A library style the dashboard has (it was picked, TY-13) is offered among the library's, as
 * the dashboard has it, not twice.
 */
function offeredFor(type: ScreenTile['type'], dashboard: Dashboard, library: StyleLibraryState) : { presets: Preset[]; fromLibrary: Preset[] } {
    const fromLibrary = libraryStylesOf(library, type);
    const presets = presetsOf(type, dashboard);
    const isLibrarys = (preset: Preset) : boolean => preset.id === undefined && fromLibrary.some((each) => sameName(each.name, preset.name));

    return {
        presets: presets.filter((preset) => !isLibrarys(preset)),
        fromLibrary: fromLibrary.map((each) => {
            const own = presets.find((preset) => preset.id === undefined && sameName(preset.name, each.name));

            return own ? { ...own, ...(each.id ? { id: each.id } : {}) } : each;
        }),
    };
}

/** Whether a new tile of `type` has a style to choose besides "Standard" (TY-6): a built-in one, the dashboard's, or the library's, once that is read. */
export function hasStyleChoice(type: ScreenTile['type'], dashboard: Dashboard, library: StyleLibraryState) : boolean {
    const { presets, fromLibrary } = offeredFor(type, dashboard, library);

    return presets.length > 0 || fromLibrary.length > 0;
}

/** The dashboard with `tile` changed by `change` and the styles it gives, every other tile kept as it is with them (TY-12). */
function withTileAndStyles(dashboard: Dashboard, tileId: string, change: (list: readonly StyleEntry[] | undefined, tile: ScreenTile) => { list: StyleEntry[]; tile: ScreenTile }) : Dashboard {
    const tile = dashboard.screens.flatMap((screen) => screen.tiles).find((each) => each.id === tileId);
    if (!tile) {
        return dashboard;
    }

    const changed = change(dashboard.tileStyles, tile);

    return withTile(withTileStyles(dashboard, changed.list), changed.tile);
}

/** A span's size on the screen; before the screen is laid out, about as a cell of the 4-column grid, 80 pixels. */
function sizeOn(geometry: GridGeometry | undefined, span: Size) : Size {
    return geometry ? tileRect({ x: 1, y: 1, ...span }, geometry) : { width: 80 * span.width, height: 80 * span.height };
}

/** The span of a new tile of `type` for a style made for `shape`: its usual one for any shape (TY-10). */
function spanFor(type: CatalogType, shape: StyleShape | undefined, grid: Grid, geometry: GridGeometry | undefined) : Size {
    const span = defaultSpan(catalogEntry(type), grid);

    return shape === undefined ? span : spanForShape(span, STYLE_SHAPE_RATIOS[shape], grid, (each) => sizeOn(geometry, each));
}

/** A preview is drawn at most this many times its real size. */
const MAX_PREVIEW_SCALE = 3;

/**
 * The tile laid out at `size`, its real size on the screen, so that its title, value and icon keep
 * their proportions, and scaled to fit an area `ratio` times as wide as high, centered. Scaled up,
 * its canvases draw with as many more pixels, so that it stays sharp.
 */
function StylePreview({ tile, size, ratio, shrink = 1 }: { tile: ScreenTile; size: Size; ratio: number; shrink?: number }) : ReactNode {
    const [ref, box] = useElementSize<HTMLDivElement>();
    const scale = box.width > 0 ? Math.min(MAX_PREVIEW_SCALE, box.width / size.width, box.height / size.height) * shrink : 0;

    return (
        // `inert`: a picture of the tile, not a tile to use (a light's chip would be a button inside the style's button).
        <Box ref={ref} width="100%" aspectRatio={ratio} position="relative" pointerEvents="none" inert>
            {scale > 0 ? (
                <div
                    style={{
                        position: 'absolute',
                        top: (box.height - size.height * scale) / 2,
                        left: (box.width - size.width * scale) / 2,
                        width: size.width,
                        height: size.height,
                        transform: `scale(${scale})`,
                        transformOrigin: '0 0',
                    }}
                >
                    <CanvasMagnificationContext.Provider value={Math.max(1, scale)}>
                        {tile.type === 'group' ? <GroupTileView group={tile} /> : <TileView tile={tile} />}
                    </CanvasMagnificationContext.Provider>
                </div>
            ) : null}
        </Box>
    );
}

/** A preview fills at most this much more of its cell than the smallest one in the grid, where it is not wider than the cell: the same (the owner, 2026-10-29). */
const MOST_AREA = 1;

/**
 * How much smaller each preview is drawn than fitting its cell would make it (the owner,
 * 2026-10-29: square ones looked much larger than wide ones beside them). A preview not wider than
 * the cell, which fills its height, is made smaller to fill at most the area of the smallest preview
 * in the grid (`MOST_AREA`); a wider one, which fills its width, is left. Previews of one
 * shape are all left.
 */
function shrinksOf(items: readonly GridItem[], ratio: number) : Map<string, number> {
    // A preview's share of the cell's area, fitted: a wider one by its width, another by its height.
    const areaOf = (item: GridItem) : number => {
        const own = item.size.width / item.size.height;

        return own >= ratio ? ratio / own : own / ratio;
    };
    const smallest = Math.min(...items.map(areaOf));

    return new Map(items.map((item) => {
        const own = item.size.width / item.size.height;

        return [item.key, own > ratio ? 1 : Math.min(1, Math.sqrt((MOST_AREA * smallest) / areaOf(item)))];
    }));
}

/**
 * The grid of styles: two to a row, one on a phone (the owner, 2026-10-29), every cell the same
 * (with three, a thin border scaled down could not be seen). Each preview is fitted into an area of
 * one shape, the most common one among them (the middle one), from 3:4 to 2:1: an existing tile's
 * previews, all of its shape, fill it. The names line up. Its tiles show sample data for what they
 * have no source for.
 */
function StyleGrid({ items, current, onPick }: { items: readonly GridItem[]; current: string | undefined; onPick: (key: string) => void }) : ReactNode {
    const live = useTileEnvironment();
    const environment = useMemo(() => sampleEnvironment(live), [live]);
    const hasMarks = items.some((item) => item.mark !== undefined);
    const ratios = items.map((item) => item.size.width / item.size.height).sort((a, b) => a - b);
    const ratio = Math.min(PREVIEW_RATIO.max, Math.max(PREVIEW_RATIO.min, ratios[Math.floor(ratios.length / 2)] ?? 1));
    const shrinks = shrinksOf(items, ratio);

    return (
        <TileEnvironmentContext.Provider value={environment}>
            <Box display="grid" gridTemplateColumns={{ base: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }} gap="3">
                {items.map((item) => {
                    const isCurrent = item.key === current;

                    return (
                        <Box
                            as="button"
                            key={item.key}
                            aria-label={item.name}
                            aria-pressed={isCurrent}
                            data-style-choice={item.key}
                            onClick={() => onPick(item.key)}
                            display="flex"
                            flexDirection="column"
                            textAlign="center"
                            p="1.5"
                            borderRadius="lg"
                            borderWidth="2px"
                            borderColor={isCurrent ? 'tilez.fg' : 'transparent'}
                            _hover={{ bg: 'bg.muted' }}
                            cursor="pointer"
                        >
                            <StylePreview tile={item.tile} size={item.size} ratio={ratio} shrink={shrinks.get(item.key) ?? 1} />
                            <Text fontSize="sm" mt="1" fontWeight={isCurrent ? 'semibold' : 'normal'}>
                                {item.name}
                            </Text>
                            {/* Its room kept in every cell where any has one, so that the names line up. */}
                            {hasMarks ? (
                                <Text fontSize="xs" color="fg.muted">
                                    {item.mark ?? ' '}
                                </Text>
                            ) : null}
                        </Box>
                    );
                })}
            </Box>
        </TileEnvironmentContext.Provider>
    );
}

/**
 * The library's styles for the tile's type (SY-11), after the others, under their heading: a note
 * where the library cannot be read; nothing where it has none for the type.
 */
function LibraryStyles({ state, items, current, onPick }: { state: StyleLibraryState; items: readonly GridItem[]; current: string | undefined; onPick: (key: string) => void }) : ReactNode {
    if (state.status === 'ready' && items.length === 0) {
        return null;
    }

    return (
        <Stack gap="2" pt="3" data-testid="library-styles">
            <Text fontWeight="semibold">From the library</Text>
            {state.status === 'loading' ? <Working text="Looking in the library…" /> : null}
            {state.status === 'failed' ? <ChromeNote status="info" text={`Couldn't load the styles from Tilez Cloud: ${state.reason}`} /> : null}
            {state.status === 'ready' ? <StyleGrid items={items} current={current} onPick={onPick} /> : null}
        </Stack>
    );
}

/** The library's styles for a tile of `type`, once read (SY-11). */
const libraryStylesOf = (state: StyleLibraryState, type: ScreenTile['type']) : Preset[] => (state.status === 'ready' ? stylesFor(state.library.tileStyles, type) : []);

/** A question before a style replaces a look of its own (TY-3). */
function ReplaceQuestion({ name, message, onReplace, onKeep }: { name: string; message: string; onReplace: () => void; onKeep: () => void }) : ReactNode {
    return <ConfirmDialog title={`Use "${name}"?`} message={message} confirm="Replace" cancel="Keep its own" onConfirm={onReplace} onCancel={onKeep} />;
}

export interface StylePickerRowProps {
    tile: ScreenTile;
    dashboard: Dashboard;
    /** The tile's size on the screen, in pixels; unknown before the screen is laid out. */
    tileSize: Size | undefined;
    /** The title a preview shows for a tile without one: its type's name. */
    title: string;
    /** A change of the dashboard's styles, with the tiles it changes (TY-13): a style picked, renamed or deleted. */
    onChangeDashboard: (change: (dashboard: Dashboard) => Dashboard) => void;
    /** A style was picked: the tile's options changed under the dialog's forms, which start afresh. */
    onPicked?: (() => void) | undefined;
}

/** What is wrong with `name` for a style of the user's own for `type`; `others` are the names it may not take. */
function nameProblem(type: ScreenTile['type'], name: string, others: readonly string[]) : string | undefined {
    const trimmed = name.trim();
    if (trimmed === '') {
        return 'A name is needed.';
    }
    if (isBuiltInStyleName(type, trimmed)) {
        return `"${trimmed}" is a built-in style.`;
    }

    return others.includes(trimmed) ? `You have a style "${trimmed}" already.` : undefined;
}

/** A new name for one of the user's own styles. */
function RenameDialog({ type, name, others, onRename, onClose }: { type: ScreenTile['type']; name: string; others: readonly string[]; onRename: (name: string) => void; onClose: () => void }) : ReactNode {
    const [typed, setTyped] = useState(name);
    const problem = typed.trim() === name ? undefined : nameProblem(type, typed, others);

    return (
        <ChromeDialog
            title={`Rename "${name}"`}
            onClose={onClose}
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" disabled={problem !== undefined} onClick={() => onRename(typed.trim())}>
                        Rename
                    </Button>
                </>
            }
        >
            <Stack gap="3">
                <Input aria-label="Name" value={typed} onChange={(event) => setTyped(event.target.value)} />
                {problem ? <ChromeNote status="warning" text={problem} /> : null}
                <Text fontSize="sm" color="fg.muted">
                    Tiles given this style keep it, under its new name.
                </Text>
            </Stack>
        </ChromeDialog>
    );
}

/** The user's own styles for the tile's type, under the grid: renamed or deleted (TY-9). */
function OwnStyles({ type, own, onChangeDashboard }: { type: ScreenTile['type']; own: readonly Preset[]; onChangeDashboard: StylePickerRowProps['onChangeDashboard'] }) : ReactNode {
    const [renaming, setRenaming] = useState<Preset>();
    const [deleting, setDeleting] = useState<Preset>();
    if (own.length === 0) {
        return null;
    }

    return (
        <>
            <SettingsGroup title="Your styles">
                {own.map((style) => (
                    <SettingsRow
                        key={style.name}
                        title={style.name}
                        detail={style.shape ? `For ${style.shape} tiles` : 'For any shape'}
                        opens={false}
                        end={
                            <HStack gap="2">
                                <Button size="xs" variant="outline" onClick={() => setRenaming(style)}>
                                    Rename
                                </Button>
                                <Button size="xs" variant="outline" colorPalette="red" onClick={() => setDeleting(style)}>
                                    Delete
                                </Button>
                            </HStack>
                        }
                    />
                ))}
            </SettingsGroup>
            {renaming ? (
                <RenameDialog
                    type={type}
                    name={renaming.name}
                    others={own.map((style) => style.name).filter((name) => name !== renaming.name)}
                    onRename={(name) => {
                        onChangeDashboard((dashboard) => renameStyle(dashboard, type, renaming.name, name));
                        setRenaming(undefined);
                    }}
                    onClose={() => setRenaming(undefined)}
                />
            ) : null}
            {deleting ? (
                <ConfirmDialog
                    title={`Delete "${deleting.name}"?`}
                    message="Tiles given this style keep how they look."
                    confirm="Delete"
                    cancel="Keep it"
                    onConfirm={() => {
                        onChangeDashboard((dashboard) => deleteStyle(dashboard, type, deleting.name));
                        setDeleting(undefined);
                    }}
                    onCancel={() => setDeleting(undefined)}
                />
            ) : null}
        </>
    );
}

const SHAPE_CHOICES = [
    { value: 'any', label: 'Any shape' },
    { value: 'wide', label: 'Wide' },
    { value: 'square', label: 'Square' },
    { value: 'tall', label: 'Tall' },
] as const;

export interface SaveStyleRowProps {
    tile: ScreenTile;
    dashboard: Dashboard;
    /** The tile's size on the screen, for the shape it suggests; unknown before the screen is laid out. */
    tileSize: Size | undefined;
    onChangeDashboard: StylePickerRowProps['onChangeDashboard'];
}

/**
 * "Save as style…" in a tile's dialog (TY-9, TY-13): a name and a shape, the one nearest the tile's
 * first (TY-10); how the tile looks is saved as a named style of the dashboard for its type, and the
 * tile is given it. A name of one of the user's own replaces that style, and so changes the tiles
 * that have it.
 */
export function SaveStyleRow({ tile, dashboard, tileSize, onChangeDashboard }: SaveStyleRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const size = tileSize ?? sizeOn(undefined, tile.layout);
    const [name, setName] = useState('');
    const [shape, setShape] = useState<string>(nearestStyleShape(size.width / size.height));
    if (tile.type === 'group') {
        return null;
    }

    const own = (dashboard.tileStyles ?? []).filter((style) => style.name !== undefined && style.type === tile.type).map((style) => style.name as string);
    const trimmed = name.trim();
    const problem = nameProblem(tile.type, name, []);
    const isReplacing = own.some((each) => sameName(each, trimmed));
    const save = () : void => {
        onChangeDashboard((current) => withTileAndStyles(current, tile.id, (list, now) => saveAsStyle(list, now, trimmed, shape === 'any' ? undefined : (shape as StyleShape))));
        setName('');
        setOpen(false);
    };

    return (
        <ScreenRow
            label="Save as style…"
            value=""
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="4">
                    <Text fontSize="sm" color="fg.muted">
                        Saves how this tile looks as a style, to pick for other {catalogEntry(tile.type).name.toLowerCase()} tiles on this dashboard. Changing the style later changes every tile that uses it.
                    </Text>
                    <SettingsGroup>
                        <Box px="4" py="3">
                            <Input aria-label="Style name" placeholder="A name, such as Living room" value={name} onChange={(event) => setName(event.target.value)} />
                        </Box>
                        <ChoiceField label="Tile shape" options={SHAPE_CHOICES} value={shape} onChange={(picked) => setShape(picked ?? 'any')} helper="New tiles with this style get this shape." />
                    </SettingsGroup>
                    {trimmed !== '' && problem ? <ChromeNote status="warning" text={problem} /> : null}
                    {isReplacing ? <ChromeNote status="info" text={`This replaces your style "${trimmed}"; the tiles that use it change too.`} /> : null}
                    <Button colorPalette="tilez" alignSelf="flex-end" disabled={problem !== undefined} onClick={save}>
                        {isReplacing ? 'Replace' : 'Save'}
                    </Button>
                </Stack>
            }
        />
    );
}

/** The row "Style" in a tile's dialog, for every type: "Standard", and each style at the tile's own size (TY-10). */
export function StylePickerRow({ tile, dashboard, tileSize, title, onChangeDashboard, onPicked }: StylePickerRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const [asking, setAsking] = useState<{ key: string; message: string }>();

    const library = useStyleLibrary();
    const { presets, fromLibrary } = offeredFor(tile.type, dashboard, library);
    const list = dashboard.tileStyles;
    const named = givenStyle(list, tile);
    const given = named?.name === undefined ? undefined : [...presets, ...fromLibrary].find((preset) => sameName(preset.name, named.name as string));
    const current = given ? keyOf(given) : DASHBOARDS.key;
    const size = tileSize ?? sizeOn(undefined, tile.layout);
    const shape = nearestStyleShape(size.width / size.height);
    const choices: { key: string; name: string; preset: Preset | undefined }[] = [
        { ...DASHBOARDS, preset: undefined },
        ...presets.map((preset) => ({ key: keyOf(preset), name: preset.name, preset })),
    ];
    const libraryChoices = fromLibrary.map((preset) => ({ key: keyOf(preset), name: preset.name, preset }));
    const itemOf = (choice: { key: string; name: string; preset: Preset | undefined }) : GridItem => ({
        key: choice.key,
        name: choice.name,
        tile: previewOf(list, tile, choice.preset, title),
        size,
        mark: choice.preset?.shape !== undefined && choice.preset.shape !== shape ? `Made for ${choice.preset.shape} tiles` : undefined,
    });
    const items: GridItem[] = choices.map(itemOf);
    const everyChoice = [...choices, ...libraryChoices];

    const apply = (key: string) : void => {
        const preset = everyChoice.find((choice) => choice.key === key)?.preset;

        onChangeDashboard((now) => withTileAndStyles(now, tile.id, (styles, current) => pickStyle(styles, current, preset)));
        setAsking(undefined);
        setOpen(false);
        onPicked?.();
    };
    const pick = (key: string) : void => {
        const message = lossOf(list, tile, everyChoice.find((choice) => choice.key === key)?.preset);

        // The style it has, picked again: nothing to do, unless the tile has changes of its own that it would clear.
        if (key === current && message === undefined) {
            setOpen(false);

            return;
        }

        if (message) {
            setAsking({ key, message });
        } else {
            apply(key);
        }
    };

    return (
        <>
            <ScreenRow
                label="Style"
                value={given ? given.name : DASHBOARDS.name}
                isOpen={isOpen}
                onOpen={() => setOpen(true)}
                onClose={() => setOpen(false)}
                screen={
                    <Stack gap="3">
                        <Text fontSize="sm" color="fg.muted">
                            A style sets how the tile looks. Changing a style later changes every tile that uses it. What the tile shows, and its style rules, stay as they are.
                        </Text>
                        <StyleGrid items={items} current={current} onPick={pick} />
                        <LibraryStyles state={library} items={libraryChoices.map(itemOf)} current={current} onPick={pick} />
                        <OwnStyles type={tile.type} own={presets.filter((preset) => preset.id === undefined)} onChangeDashboard={onChangeDashboard} />
                    </Stack>
                }
            />
            {asking ? (
                <ReplaceQuestion
                    name={everyChoice.find((choice) => choice.key === asking.key)?.name ?? ''}
                    message={asking.message}
                    onReplace={() => apply(asking.key)}
                    onKeep={() => setAsking(undefined)}
                />
            ) : null}
        </>
    );
}

export interface NewTileStyleDialogProps {
    type: CatalogType;
    dashboard: Dashboard;
    geometry: GridGeometry | undefined;
    onPick: (style: NewTileStyle) => void;
    onClose: () => void;
}

/**
 * The step "Style" when adding a tile (TY-6), after its type, where styles are for it: "Standard" first and chosen,
 * each style at its own shape, one for any shape at the type's usual size (TY-10). A tap on one
 * adds the tile with that style, at that size.
 */
export function NewTileStyleDialog({ type, dashboard, geometry, onPick, onClose }: NewTileStyleDialogProps) : ReactNode {
    const { name } = catalogEntry(type);
    const library = useStyleLibrary();
    const withPreview = (choice: { key: string; name: string; preset: Preset | undefined }) : { key: string; name: string; preset: Preset | undefined; span: Size; tile: ScreenTile } => {
        const span = spanFor(type, choice.preset?.shape, dashboard.grid, geometry);
        const tile = newTileOf(type, span);

        return { ...choice, span, tile: previewOf(dashboard.tileStyles, tile, choice.preset, name) };
    };
    const { presets, fromLibrary } = offeredFor(type, dashboard, library);
    const choices = [{ ...DASHBOARDS, preset: undefined as Preset | undefined }, ...presets.map((preset) => ({ key: keyOf(preset), name: preset.name, preset }))].map(withPreview);
    const libraryChoices = fromLibrary.map((preset) => withPreview({ key: keyOf(preset), name: preset.name, preset }));
    const itemOf = (choice: (typeof choices)[number]) : GridItem => ({ key: choice.key, name: choice.name, tile: choice.tile, size: sizeOn(geometry, choice.span) });
    const items: GridItem[] = choices.map(itemOf);

    const pick = (key: string) : void => {
        const choice = [...choices, ...libraryChoices].find((each) => each.key === key);
        if (choice) {
            onPick({ preset: choice.preset, span: choice.span });
        }
    };

    return (
        <ChromeDialog title={`New ${name.toLowerCase()} tile: choose a style`} onClose={onClose} focusesField={false} fillsPhone>
            <Stack gap="3">
                <Text fontSize="sm" color="fg.muted">
                    {type === 'group'
                        ? 'Choose how the group looks and its shape. You pick its title next, and can change the style later.'
                        : 'Choose how the tile looks and its shape. You pick its data next, and can change the style later.'}
                </Text>
                <StyleGrid items={items} current={DASHBOARDS.key} onPick={pick} />
                <LibraryStyles state={library} items={libraryChoices.map(itemOf)} current={DASHBOARDS.key} onPick={pick} />
            </Stack>
        </ChromeDialog>
    );
}

export interface UseForEveryRowProps {
    tile: ScreenTile;
    dashboard: Dashboard;
    onChangeDashboard: StylePickerRowProps['onChangeDashboard'];
}

/** The field at `path` in the form, through its groups and their ways. */
function fieldAt(form: Form, path: readonly string[]) : FormField | undefined {
    const [name, ...rest] = path;
    const fields = [...form.fields, ...(form.alternatives ?? []).flatMap((alternative) => alternative.form.fields)];
    const field = fields.find((each) => each.name === name);

    if (!field || rest.length === 0) {
        return field;
    }

    return field.kind === 'group' ? fieldAt(field.form, rest) : undefined;
}

/**
 * A value as the list of a tile's own look shows it, in words (editor-usability.md EU-30): a choice
 * by its label, on or off, a color or an icon by its name, `null` (taken away) as "None"; a list or
 * an object as JSON.
 */
function shownValue(value: unknown, field: FormField | undefined) : string {
    if (value === null) {
        return 'None';
    }
    if (typeof value === 'boolean') {
        return value ? 'On' : 'Off';
    }
    if (typeof value === 'number') {
        return String(value);
    }
    if (Array.isArray(value)) {
        return String(value.length);
    }
    if (typeof value !== 'string') {
        return typeof value === 'object' ? String(Object.keys(value).length) : JSON.stringify(value);
    }
    // A color, a border or a background taken away.
    if (value === 'none') {
        return 'None';
    }

    const label = field?.kind === 'choice' ? choiceLabels(field)[value] : undefined;
    const hint = field?.schema['x-hint'];

    if (label !== undefined) {
        return label;
    }
    if (field?.name === 'gaugeStyle' && Object.hasOwn(GAUGE_STYLE_NAMES, value)) {
        return GAUGE_STYLE_NAMES[value as keyof typeof GAUGE_STYLE_NAMES];
    }
    if (hint === 'icon') {
        return iconWords(value);
    }
    if (hint === 'colors' && GRADIENT_NAMES.includes(value)) {
        return gradientWords(value);
    }

    return /^#[0-9a-f]{3,8}$/i.test(value) ? colorWords(value) : value;
}

let styleForm: Form | undefined;

/** The field of a value of a tile's own look, by its key: `options.gauge.colors`, `style.titleAlign`. */
function fieldOfLook(key: string, optionsForm: Form | undefined) : FormField | undefined {
    const [where, ...path] = key.split('.');

    if (where === 'options') {
        return optionsForm ? fieldAt(optionsForm, path) : undefined;
    }

    styleForm ??= readForm(tileStyleJsonSchema());

    return where === 'style' ? fieldAt(styleForm, path) : undefined;
}

/**
 * The values of a tile's own look in sections (the owner, 2026-11-10: a sparkline's or a gauge's
 * style is not mixed in with the tile's): the tile style, the tile's options, then each part (a
 * gauge, a sparkline), its name taken off its values' labels ("Gauge: Gradient" under "Gauge").
 */
function lookSections(values: readonly OwnLookValue[], typeName: string) : { title: string; values: OwnLookValue[]; labelOf: (label: string) => string }[] {
    const sections = new Map<string, { title: string; values: OwnLookValue[]; labelOf: (label: string) => string }>();
    const add = (key: string, title: string, value: OwnLookValue, labelOf: (label: string) => string) : void => {
        const section = sections.get(key) ?? { title, values: [], labelOf };
        section.values.push(value);
        sections.set(key, section);
    };

    for (const value of values) {
        const path = value.key.split('.');
        const part = path[0] === 'options' && path.length > 2 ? value.label.split(': ')[0] : undefined;

        if (path[0] === 'style') {
            add('style', 'Customize', value, (label) => label);
        } else if (part !== undefined) {
            add(`part:${path[1] ?? ''}`, part, value, (label) => label.split(': ').slice(1).join(': '));
        } else {
            add('options', typeName, value, (label) => label);
        }
    }

    const order = (key: string) : number => (key === 'style' ? 0 : key === 'options' ? 1 : 2);

    return [...sections.entries()].sort(([a], [b]) => order(a) - order(b)).map(([, section]) => section);
}

/** A part's name in a sentence: "a gauge". */
const PART_NAMES: Record<string, string> = { gauge: 'a gauge', sparkline: 'a sparkline' };

/**
 * "Use for every …" in a tile's dialog (TY-15): the values of the tile's own look that are ticked
 * become the style of its type in the dashboard, which every tile of the type then follows where it
 * sets nothing of its own. Every value is ticked at first; one left unticked stays the tile's own
 * (the owner, 2026-11-09), so that a unit or a caption need not spread to the type's other tiles.
 */
export function UseForEveryRow({ tile, dashboard, onChangeDashboard }: UseForEveryRowProps) : ReactNode {
    const [isAsking, setAsking] = useState(false);
    const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
    const name = catalogEntry(tile.type).name.toLowerCase();
    const others = tilesFollowing(dashboard, tile.type, tile.id);
    const values = ownLookValues(dashboard.tileStyles, tile);
    // Its options' fields, for their values in words.
    const optionsForm = tile.type === 'group' ? undefined : optionsFormOf(tile.type);
    const ticked = values.filter((value) => !unticked.has(value.key));
    // Under one rule for every entry, a gauge's value in the type's style gives every tile of the type a gauge (the owner, 2026-11-10).
    const added = isAsking ? partsAddedForEvery(dashboard, tile, ticked.map((value) => value.key)) : [];
    const close = () : void => {
        setAsking(false);
        setUnticked(new Set());
    };
    const toggle = (key: string, isTicked: boolean) : void => {
        setUnticked((current) => {
            const next = new Set(current);
            if (isTicked) {
                next.delete(key);
            } else {
                next.add(key);
            }

            return next;
        });
    };

    return (
        <>
            <SettingsRow title={`Use for every ${name} tile`} detail={`Make every ${name} tile look like this one`} onClick={() => setAsking(true)} />
            {isAsking ? (
                <ChromeDialog
                    title={`Use for every ${name} tile`}
                    onClose={close}
                    isQuestion
                    footer={
                        <>
                            <Button variant="outline" onClick={close}>
                                Cancel
                            </Button>
                            <Button
                                colorPalette="tilez"
                                disabled={ticked.length === 0}
                                onClick={() => {
                                    const keys = ticked.map((value) => value.key);

                                    onChangeDashboard((current) => {
                                        const now = current.screens.flatMap((screen) => screen.tiles).find((each) => each.id === tile.id);

                                        return now ? useForEveryTile(current, now, keys) : current;
                                    });
                                    close();
                                }}
                            >
                                Use for every one
                            </Button>
                        </>
                    }
                >
                    {values.length === 0 ? (
                        <Text>This tile has no look of its own: it already looks like the other {name} tiles.</Text>
                    ) : (
                        <Stack gap="3">
                            <Text>
                                What is ticked becomes the style of every {name} tile
                                {others > 0 ? ` (${others === 1 ? '1 other changes' : `${others} others change`}, unless they set it themselves)` : ''}. What you untick stays on this tile only.
                            </Text>
                            <Stack gap="4" data-testid="own-look-values">
                                {lookSections(values, catalogEntry(tile.type).name).map((section) => (
                                    <Stack key={section.title} gap="2">
                                        <Text fontSize="xs" fontWeight="semibold" color="casa.groupTitle" textTransform="uppercase" letterSpacing="wider">
                                            {section.title}
                                        </Text>
                                        {section.values.map((value) => (
                                            <Checkbox.Root key={value.key} checked={!unticked.has(value.key)} onCheckedChange={(change) => toggle(value.key, change.checked === true)}>
                                                <Checkbox.HiddenInput />
                                                <Checkbox.Control />
                                                <Checkbox.Label>
                                                    {section.labelOf(value.label)}: {shownValue(value.value, fieldOfLook(value.key, optionsForm))}
                                                </Checkbox.Label>
                                            </Checkbox.Root>
                                        ))}
                                    </Stack>
                                ))}
                            </Stack>
                            {added.length > 0 ? <Text data-testid="parts-added">This also gives {added.map((part) => PART_NAMES[part] ?? part).join(' and ')} to the {name} tiles that have none.</Text> : null}
                            <Text fontSize="sm" color="fg.muted">
                                To undo this later, clear the {name} tiles&apos; style in Dashboard style.
                            </Text>
                        </Stack>
                    )}
                </ChromeDialog>
            ) : null}
        </>
    );
}

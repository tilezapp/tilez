import { useCallback, useReducer, useState, type ReactNode } from 'react';
import { applyDashboardTemplate, typeDefaults, typesWithDefaults, withTileStyles, withTypeDefaults, type Dashboard, type ScreenTile } from '@tilez/model';
import { deepEqual } from '@tilez/util';
import { bridge } from '../bridge/native_bridge.ts';
import type { StyleLibraryState } from '../data/style_library.ts';
import { toaster } from '../ui/chakra.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { tileRect, type GridGeometry } from '../screens/grid.ts';
import type { ScreenEditing } from '../screens/screen_view.tsx';
import {
    addScreen,
    addSourceTiles,
    changeDashboard,
    changeScreen,
    deleteConnection,
    deleteScreen,
    deleteTiles,
    moveScreen,
    moveToScreen,
    newScreenName,
    reorderTile,
    replaceTileJson,
    renameConnection,
    setBackground,
    setConnection,
    setGrid,
    setTileStyle,
    tapsTo,
    type Draft,
} from './dashboard_edits.ts';
import { AddTilePicker, ChooseFromSystem } from './choose_from_systems.tsx';
import { ConnectionsDialog } from './connections_dialog.tsx';
import { CopyTileDialog } from './copy_tile_dialog.tsx';
import { colorsUsedIn } from '../forms/color_fields.tsx';
import { DashboardTemplateDialog } from './dashboard_template_picker.tsx';
import { DashboardStyleDialog, ScreenPicker, ScreensDialog, TilePicker } from './edit_dialogs.tsx';
import { editorReducer, NOT_EDITING } from './editor_state.ts';
import { TileActions } from './tile_actions.tsx';
import { TileDialog } from './tile_dialog.tsx';
import { NewTileStyleDialog, hasStyleChoice } from './tile_style_picker.tsx';
import { catalogEntry, type CatalogType } from './tile_catalog.ts';

// Edit mode on the screen: what the buttons next to the selection, the side menu's edit buttons and
// the dialogs do, as actions on edit mode's state (`editor_state.ts`: the working copy, P-3, the
// selected tile, the open dialog and question). The dashboard app shows the working copy's screens
// and saves it.

let isEditModeRequested = false;

/** The dashboard that is loaded next opens in edit mode: a new one, made on this device (D-3). */
export function requestEditMode() : void {
    isEditModeRequested = true;
}

/** Whether edit mode was asked for; asks only once. */
export function takeEditModeRequest() : boolean {
    const requested = isEditModeRequested;
    isEditModeRequested = false;

    return requested;
}

export interface Editor {
    draft: Draft | null;
    begin: () => void;
    end: () => void;
    /** Edit mode on the shown screen, for the screen view. */
    screenEditing: ScreenEditing | undefined;
    openTilePicker: () => void;
    openScreens: () => void;
    /** The dashboard's connections (§7; in edit mode, the owner's choice). */
    openConnections: () => void;
    /** The dashboard's style: its background, grid and default tile style (T-2a, §5.11). */
    openColors: () => void;
    /** The open dialog or question, if any. */
    overlay: ReactNode;
    /** Closes the open dialog or question as it is, keeping the working copy: one that failed while drawn. */
    closeOverlay: () => void;
}

/** How long the notice of a tile copied to another dashboard stays. */
const COPIED_NOTICE_MS = 8_000;

const nameOf = (tile: ScreenTile) : string => (tile.label ? `"${tile.label}"` : `this ${catalogEntry(tile.type).name.toLowerCase()} tile`);

/** What deleting a screen takes with it: its tiles, and the taps that go to it (tiles spec TA-5), unless another screen has its name too. */
function screenDeletion(dashboard: Dashboard, index: number) : { name: string; count: number; taps: number } {
    const { screens } = dashboard;
    const name = screens[index]?.name ?? '';
    const count = screens[index]?.tiles.length ?? 0;
    const taps = screens.some((screen, other) => other !== index && screen.name === name) ? 0 : tapsTo(dashboard, name);

    return { name, count, taps };
}

export function useEditor(saved: Dashboard | undefined, screenIndex: number, setScreenIndex: (index: number) => void, onSaveAs: (draft: Draft) => void) : Editor {
    const [state, dispatch] = useReducer(editorReducer, NOT_EDITING);
    const [geometry, setGeometry] = useState<GridGeometry>();
    const { draft, selectedId, dialog, question } = state;

    /** A change of the working copy, made from it as it is then. */
    const edit = (change: (current: Draft) => Draft) : void => dispatch({ type: 'edit', edit: change });
    const close = () : void => dispatch({ type: 'close' });
    const select = useCallback((id: string | undefined) : void => dispatch({ type: 'select', id }), []);

    const screen = draft?.dashboard.screens[screenIndex];

    /** The dialog of a tile of the screen: the toolbar's Edit, or a double-click of the mouse. */
    const openTile = (id: string) : void => dispatch({ type: 'openTile', screenIndex, id });

    /** Deletes a screen; the shown screen stays shown, and if it was the one deleted, the one before it (or the new first). */
    const removeScreen = (index: number) : void => {
        const screenCount = draft?.dashboard.screens.length ?? 0;

        edit((current) => deleteScreen(current, index));
        select(undefined);
        dispatch({ type: 'dismiss' });
        setScreenIndex(screenIndex > index ? screenIndex - 1 : Math.min(screenIndex, screenCount - 2));
    };

    /**
     * The toolbar next to the selected tile: Edit, Duplicate and Delete as icons, the rest behind ⋯
     * (EU-26). On a fixed grid, where tiles may overlap, the order they are drawn in too (L-8); not
     * for a group, which is always drawn below the others.
     */
    const renderActions = () : ReactNode => {
        const tile = screen?.tiles.find((candidate) => candidate.id === selectedId);
        if (!tile || !draft) {
            return null;
        }

        return (
            <TileActions
                actions={[
                    { label: 'Edit', icon: 'pen', onClick: () => openTile(tile.id) },
                    { label: 'Duplicate', icon: 'clone', onClick: () => dispatch({ type: 'duplicate', screenIndex, id: tile.id }) },
                    // The rest by name, behind ⋯ (editor-usability.md EU-26).
                    { label: 'Move to another screen', icon: 'arrow-right-to-bracket', inMenu: true, onClick: () => dispatch({ type: 'open', dialog: { kind: 'move' } }) },
                    { label: 'Copy to another dashboard', icon: 'file-export', inMenu: true, onClick: () => dispatch({ type: 'open', dialog: { kind: 'copy' } }) },
                    ...(draft.dashboard.grid.rows !== undefined && tile.type !== 'group'
                        ? [
                            { label: 'Bring to front', icon: 'bring-front', inMenu: true, onClick: () => edit((current) => reorderTile(current, screenIndex, tile.id, 'front')) },
                            { label: 'Send to back', icon: 'send-back', inMenu: true, onClick: () => edit((current) => reorderTile(current, screenIndex, tile.id, 'back')) },
                        ]
                        : []),
                    { label: 'Delete', icon: 'trash-can', danger: true, onClick: () => dispatch({ type: 'ask', question: { kind: 'deleteTile', id: tile.id } }) },
                ]}
            />
        );
    };

    const screenEditing: ScreenEditing | undefined = draft
        ? {
            // Only the tile's own dialog keeps its frame in view (EU-16): any other, such as Dashboard
            // style, edits no tile. The selection comes back as the dialog closes.
            selectedId: dialog === undefined || dialog.kind === 'tile' ? selectedId : undefined,
            onSelect: select,
            onOpen: openTile,
            onChange: (tiles: ScreenTile[]) =>
                edit((current) => ({
                    ...current,
                    dashboard: { ...current.dashboard, screens: current.dashboard.screens.map((each, index) => (index === screenIndex ? { ...each, tiles } : each)) },
                })),
            renderActions,
            onGeometry: setGeometry,
            // The dashboard shows dimmed around the dialog, and takes no taps (EU-16).
            isDialogOpen: dialog !== undefined,
        }
        : undefined;

    let overlay: ReactNode = null;
    if (draft && question?.kind === 'deleteTile') {
        const asked = question;
        const tile = screen?.tiles.find((candidate) => candidate.id === asked.id);
        overlay = (
            <ConfirmDialog
                message={`Delete ${tile ? nameOf(tile) : 'this tile'}? You can only get it back by canceling all your edits (Cancel in the menu).`}
                confirm="Delete"
                cancel="Keep"
                onConfirm={() => {
                    edit((current) => deleteTiles(current, screenIndex, new Set([asked.id])));
                    select(undefined);
                    dispatch({ type: 'dismiss' });
                }}
                onCancel={() => dispatch({ type: 'dismiss' })}
            />
        );
    } else if (draft && question?.kind === 'deleteScreen') {
        const { index } = question;
        const { name, count, taps } = screenDeletion(draft.dashboard, index);
        const tiles = count === 0 ? '' : ` and its ${count} tile${count === 1 ? '' : 's'}`;
        const tapping = taps === 0 ? '' : ` ${taps} other tile${taps === 1 ? ' opens' : 's open'} this screen when tapped; a tap on ${taps === 1 ? 'it' : 'them'} will then do nothing.`;
        overlay = <ConfirmDialog message={`Delete the screen "${name}"${tiles}?${tapping}`} confirm="Delete" cancel="Keep" onConfirm={() => removeScreen(index)} onCancel={() => dispatch({ type: 'dismiss' })} />;
    } else if (draft && dialog?.kind === 'tiles') {
        const pick = (type: CatalogType, library: StyleLibraryState) : void => {
            // A style step where there is a style to choose (tile-styles.md TY-6); not for the video tile (the owner 2026-11-19).
            if (catalogEntry(type).skipsStyleStep || !hasStyleChoice(type, draft.dashboard, library)) {
                dispatch({ type: 'addTile', screenIndex, tileType: type });
            } else {
                dispatch({ type: 'open', dialog: { kind: 'tileStyle', type } });
            }
        };

        // Below the types, the systems to tick things of (editor-usability.md EU-29).
        overlay = bridge ? (
            <AddTilePicker shell={bridge} dashboard={draft.dashboard} onClose={close} onPick={pick} onPickSystem={(name) => dispatch({ type: 'open', dialog: { kind: 'choose', connection: name } })} />
        ) : (
            <TilePicker onClose={close} onPick={pick} />
        );
    } else if (draft && dialog?.kind === 'choose' && bridge) {
        const { connection } = dialog;
        overlay = (
            <ChooseFromSystem
                shell={bridge}
                dashboard={draft.dashboard}
                name={connection}
                screenIndex={screenIndex}
                onAdd={(tiles) => {
                    edit((current) => addSourceTiles(current, screenIndex, tiles));
                    close();
                }}
                onBack={() => dispatch({ type: 'open', dialog: { kind: 'tiles' } })}
            />
        );
    } else if (draft && dialog?.kind === 'tileStyle') {
        const { type } = dialog;
        overlay = <NewTileStyleDialog type={type} dashboard={draft.dashboard} geometry={geometry} onPick={(style) => dispatch({ type: 'addTile', screenIndex, tileType: type, style })} onClose={close} />;
    } else if (draft && dialog?.kind === 'tile' && bridge) {
        const editing = dialog;
        const tileScreen = draft.dashboard.screens[editing.screenIndex];
        const tile = tileScreen?.tiles.find((candidate) => candidate.id === editing.id);
        overlay = tile ? (
            <TileDialog
                shell={bridge}
                dashboard={draft.dashboard}
                tile={tile}
                tileSize={geometry ? tileRect(tile.layout, geometry) : undefined}
                screenName={tileScreen?.name}
                isNew={editing.isNew}
                // In the dialog, not a notice over its buttons.
                notice={editing.covers ? 'The screen is full: the new tile is at the top left, over other tiles. Move it after Done, or make room.' : undefined}
                hasChanges={!deepEqual(draft.dashboard, editing.before.dashboard)}
                forms={editing.forms}
                onForms={(action) => dispatch({ type: 'tileForms', id: editing.id, action })}
                onEditTile={(update) => dispatch({ type: 'editTile', update })}
                origins={draft.origins}
                onReplaceJson={(json) => {
                    edit((current) => replaceTileJson(current, editing.screenIndex, tile.id, json));
                    dispatch({ type: 'restartForms' });
                }}
                onChangeDashboard={(change) => edit((current) => changeDashboard(current, change))}
                onStylePicked={() => dispatch({ type: 'restartForms' })}
                onAddConnection={(name, connection) => edit((current) => setConnection(current, name, connection))}
                onDone={close}
                onCancel={() => dispatch({ type: 'cancelTile' })}
            />
        ) : null;
    } else if (draft && dialog?.kind === 'move') {
        const id = selectedId;
        overlay = (
            <ScreenPicker
                screens={draft.dashboard.screens}
                current={screenIndex}
                onClose={close}
                onPick={(to) => {
                    if (id !== undefined) {
                        edit((current) => moveToScreen(current, screenIndex, id, to));
                    }
                    select(undefined);
                    close();
                }}
            />
        );
    } else if (draft && dialog?.kind === 'copy' && bridge) {
        const tile = screen?.tiles.find((candidate) => candidate.id === selectedId);
        overlay = tile ? (
            <CopyTileDialog
                shell={bridge}
                tile={tile}
                connections={draft.dashboard.connections}
                onCopied={(where) => {
                    close();
                    toaster.create({ description: `Copied ${nameOf(tile)} to ${where}.`, type: 'success', duration: COPIED_NOTICE_MS });
                }}
                onClose={close}
            />
        ) : null;
    } else if (draft && dialog?.kind === 'connections' && bridge) {
        overlay = (
            <ConnectionsDialog
                shell={bridge}
                dashboard={draft.dashboard}
                onKeep={(name, connection, previous) =>
                    edit((current) => setConnection(previous !== undefined ? renameConnection(current, previous, name) : current, name, connection))}
                onDelete={(name) => edit((current) => deleteConnection(current, name))}
                onClose={close}
                tiles={{ screenIndex, onAdd: (added) => edit((current) => addSourceTiles(current, screenIndex, added)) }}
            />
        );
    } else if (draft && dialog?.kind === 'colors') {
        // The grid is never made smaller than it is saved (DS-2): a new dashboard's own is its least.
        const least = saved?.grid ?? draft.dashboard.grid;
        overlay = (
            <DashboardStyleDialog
                background={draft.dashboard.background}
                grid={draft.dashboard.grid}
                least={least}
                style={typeDefaults(draft.dashboard.tileStyles, undefined).style}
                typeStyles={typesWithDefaults(draft.dashboard.tileStyles).map((type) => ({ type, name: catalogEntry(type).name }))}
                onClearType={(type) => edit((current) => changeDashboard(current, (dashboard) => withTileStyles(dashboard, withTypeDefaults(dashboard.tileStyles, type as ScreenTile['type'], {}))))}
                known={colorsUsedIn(draft.dashboard.screens)}
                onBackground={(background) => edit((current) => setBackground(current, background))}
                onGrid={(grid) => edit((current) => setGrid(current, grid, least))}
                onStyle={(style) => edit((current) => setTileStyle(current, style))}
                onTemplates={() => dispatch({ type: 'open', dialog: { kind: 'templates' } })}
                onClose={close}
            />
        );
    } else if (draft && dialog?.kind === 'templates') {
        const backToColors = () : void => dispatch({ type: 'open', dialog: { kind: 'colors' } });
        overlay = (
            <DashboardTemplateDialog
                dashboard={draft.dashboard}
                onApply={(template, clearOwnStyles) => {
                    edit((current) => ({ ...current, dashboard: applyDashboardTemplate(current.dashboard, template, { clearOwnStyles }) }));
                    backToColors();
                }}
                onClose={backToColors}
            />
        );
    } else if (draft && dialog?.kind === 'screens') {
        overlay = (
            <ScreensDialog
                screens={draft.dashboard.screens}
                onClose={close}
                onSaveAs={() => {
                    close();
                    onSaveAs(draft);
                }}
                onAdd={() => edit((current) => addScreen(current, newScreenName(current.dashboard), undefined))}
                onRename={(index, name) => edit((current) => changeScreen(current, index, { name }))}
                onIcon={(index, icon) => edit((current) => changeScreen(current, index, { icon }))}
                onMove={(index, by) => {
                    edit((current) => moveScreen(current, index, by));
                    if (index === screenIndex) {
                        setScreenIndex(index + by);
                    } else if (index + by === screenIndex) {
                        setScreenIndex(index);
                    }
                }}
                onDelete={(index) => {
                    const { count, taps } = screenDeletion(draft.dashboard, index);

                    if (count === 0 && taps === 0) {
                        removeScreen(index);
                    } else {
                        dispatch({ type: 'ask', question: { kind: 'deleteScreen', index } });
                    }
                }}
            />
        );
    }

    return {
        draft,
        begin: () => {
            if (saved) {
                dispatch({ type: 'begin', dashboard: saved });
            }
        },
        end: () => dispatch({ type: 'end' }),
        screenEditing,
        openTilePicker: () => dispatch({ type: 'open', dialog: { kind: 'tiles' } }),
        openScreens: () => dispatch({ type: 'open', dialog: { kind: 'screens' } }),
        openConnections: () => dispatch({ type: 'open', dialog: { kind: 'connections' } }),
        openColors: () => dispatch({ type: 'open', dialog: { kind: 'colors' } }),
        overlay,
        closeOverlay: close,
    };
}

import type { Dashboard, ScreenTile } from '@tilez/model';
import { addTile, changeTile, duplicateTile, keepNewConnections, type Draft, type NewTileStyle } from './dashboard_edits.ts';
import type { CatalogType } from './tile_catalog.ts';
import { tileFormsOf, tileFormsReducer, type TileForms, type TileFormsAction } from './tile_forms.ts';

// Edit mode's state (dashboard-editor spec P-3): the working copy, the selected tile, the dialog
// open over the screens and the question asked over it, and every way they change, as one function
// of the state and an action. Every change of the working copy goes through `withDraft`, the one
// place where undo is to record its steps (editor-usability.md §5). The dashboard app holds which
// screen is shown: an action that needs it carries it.

/** The dialog open in edit mode, with what it works on. */
export type EditorDialog =
    | { readonly kind: 'tiles' }
    // The type of the tile being added, while its style is picked (tile-styles.md TY-6).
    | { readonly kind: 'tileStyle'; readonly type: CatalogType }
    // A tile's dialog: the tile, on the screen shown when it opened; the working copy from before,
    // which Cancel puts back (a tile just added goes with it; one added over others on a full screen
    // `covers` them); and its forms (`tile_forms.ts`).
    | { readonly kind: 'tile'; readonly screenIndex: number; readonly id: string; readonly before: Draft; readonly isNew: boolean; readonly covers: boolean; readonly forms: TileForms }
    // Move to another screen, and Copy to another dashboard: the selected tile.
    | { readonly kind: 'move' }
    | { readonly kind: 'copy' }
    | { readonly kind: 'connections' }
    // "What to show" of one of the dashboard's connections, from Add a tile (editor-usability.md EU-29).
    | { readonly kind: 'choose'; readonly connection: string }
    | { readonly kind: 'colors' }
    | { readonly kind: 'templates' }
    | { readonly kind: 'screens' };

/** A question asked before a change that cannot be undone; it shows in place of the dialog. */
export type EditorQuestion = { readonly kind: 'deleteTile'; readonly id: string } | { readonly kind: 'deleteScreen'; readonly index: number };

export interface EditorState {
    /** The working copy; null outside edit mode. */
    readonly draft: Draft | null;
    readonly selectedId: string | undefined;
    readonly dialog: EditorDialog | undefined;
    readonly question: EditorQuestion | undefined;
}

export type EditorAction =
    | { readonly type: 'begin'; readonly dashboard: Dashboard }
    | { readonly type: 'end' }
    | { readonly type: 'select'; readonly id: string | undefined }
    | { readonly type: 'open'; readonly dialog: Exclude<EditorDialog, { kind: 'tile' }> }
    // Closes the dialog and its question, keeping the working copy as it is: a dialog's Close or
    // Done, and a dialog that failed while drawn.
    | { readonly type: 'close' }
    | { readonly type: 'openTile'; readonly screenIndex: number; readonly id: string }
    // A new tile, its dialog open at once (E6a).
    | { readonly type: 'addTile'; readonly screenIndex: number; readonly tileType: CatalogType; readonly style?: NewTileStyle | undefined }
    // A change of a tile dialog's forms, written to its tile as it is then. It names its tile: what a
    // driver says of a source comes late, and goes nowhere once that tile's dialog has closed.
    | { readonly type: 'tileForms'; readonly id: string; readonly action: TileFormsAction }
    // A change of the dialog's tile itself (its title, icon, style), made from the tile as it is then.
    | { readonly type: 'editTile'; readonly update: (tile: ScreenTile) => ScreenTile }
    // The dialog's forms start afresh from the tile as it is: its JSON applied, a style picked.
    | { readonly type: 'restartForms' }
    // Cancel in a tile's dialog: the tile as it was, a connection made in the dialog kept (C-6).
    | { readonly type: 'cancelTile' }
    | { readonly type: 'duplicate'; readonly screenIndex: number; readonly id: string }
    | { readonly type: 'ask'; readonly question: EditorQuestion }
    // The question goes; what it asked about is not done.
    | { readonly type: 'dismiss' }
    // A change of the working copy, made from the working copy as it is when it is applied.
    | { readonly type: 'edit'; readonly edit: (draft: Draft) => Draft };

export const NOT_EDITING: EditorState = { draft: null, selectedId: undefined, dialog: undefined, question: undefined };

/** The state with another working copy. */
function withDraft(state: EditorState, draft: Draft) : EditorState {
    return draft === state.draft ? state : { ...state, draft };
}

/** The tile of that id on that screen of the working copy. */
function tileIn(draft: Draft, screenIndex: number, id: string) : ScreenTile | undefined {
    return draft.dashboard.screens[screenIndex]?.tiles.find((tile) => tile.id === id);
}

export function editorReducer(state: EditorState, action: EditorAction) : EditorState {
    if (action.type === 'begin') {
        return { ...NOT_EDITING, draft: { dashboard: action.dashboard, origins: new Map() } };
    }

    const { draft } = state;

    // Outside edit mode there is nothing to change.
    if (draft === null) {
        return state;
    }

    switch (action.type) {
        case 'end':
            return NOT_EDITING;

        case 'select':
            return { ...state, selectedId: action.id };

        case 'open':
            return { ...state, dialog: action.dialog };

        case 'close':
            return { ...state, dialog: undefined, question: undefined };

        case 'openTile': {
            const tile = tileIn(draft, action.screenIndex, action.id);

            if (!tile) {
                return state;
            }

            return { ...state, selectedId: action.id, dialog: { kind: 'tile', screenIndex: action.screenIndex, id: action.id, before: draft, isNew: false, covers: false, forms: tileFormsOf(tile) } };
        }

        case 'addTile': {
            const added = addTile(draft, action.screenIndex, action.tileType, action.style);
            const tile = tileIn(added.draft, action.screenIndex, added.id);

            if (!tile) {
                return state;
            }

            return {
                ...withDraft(state, added.draft),
                selectedId: added.id,
                dialog: { kind: 'tile', screenIndex: action.screenIndex, id: added.id, before: draft, isNew: true, covers: added.covers, forms: tileFormsOf(tile) },
            };
        }

        case 'tileForms': {
            const { dialog } = state;
            const tile = dialog?.kind === 'tile' && dialog.id === action.id ? tileIn(draft, dialog.screenIndex, dialog.id) : undefined;

            if (dialog?.kind !== 'tile' || !tile || tile.type === 'group') {
                return state;
            }

            const next = tileFormsReducer(dialog.forms, tile, dialog.isNew, action.action);
            const changed = next.tile === tile ? draft : changeTile(draft, dialog.screenIndex, next.tile);

            return { ...withDraft(state, changed), dialog: { ...dialog, forms: next.forms } };
        }

        case 'editTile': {
            const { dialog } = state;
            const tile = dialog?.kind === 'tile' ? tileIn(draft, dialog.screenIndex, dialog.id) : undefined;

            if (dialog?.kind !== 'tile' || !tile) {
                return state;
            }

            return withDraft(state, changeTile(draft, dialog.screenIndex, action.update(tile)));
        }

        case 'restartForms': {
            const { dialog } = state;
            const tile = dialog?.kind === 'tile' ? tileIn(draft, dialog.screenIndex, dialog.id) : undefined;

            if (dialog?.kind !== 'tile' || !tile) {
                return state;
            }

            return { ...state, dialog: { ...dialog, forms: tileFormsOf(tile, dialog.forms.starts + 1) } };
        }

        case 'cancelTile': {
            const { dialog } = state;

            if (dialog?.kind !== 'tile') {
                return state;
            }

            return { ...withDraft(state, keepNewConnections(dialog.before, draft)), selectedId: dialog.isNew ? undefined : state.selectedId, dialog: undefined };
        }

        case 'duplicate': {
            const copied = duplicateTile(draft, action.screenIndex, action.id);

            return { ...withDraft(state, copied.draft), selectedId: copied.id };
        }

        case 'ask':
            return { ...state, question: action.question };

        case 'dismiss':
            return { ...state, question: undefined };

        case 'edit':
            return withDraft(state, action.edit(draft));
    }
}

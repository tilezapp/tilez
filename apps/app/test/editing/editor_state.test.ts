import { describe, expect, it } from 'vitest';
import { parseDashboard, type Dashboard, type ScreenTile } from '@tilez/model';
import { changeTile, deleteTiles, setConnection, type Draft } from '../../src/editing/dashboard_edits.ts';
import { editorReducer, NOT_EDITING, type EditorAction, type EditorState } from '../../src/editing/editor_state.ts';

function dashboardOf(tiles: Record<string, unknown>[]) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({
        schemaVersion: 1,
        grid: { columns: 48, rows: 48 },
        connections: { hub: { driver: 'hubitat', config: { host: 'hub.test', appId: 1, token: 't' } } },
        screens: [{ name: 'Main', tiles }, { name: 'Other', tiles: [] }],
    }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

const light = (id: string, x: number) : Record<string, unknown> => ({ type: 'light', id, label: id, layout: { x, y: 1, width: 4, height: 4 }, dataSource: { connection: 'hub', params: { device: id } } });

const SAVED = dashboardOf([light('a', 1), light('b', 9)]);
const BRIDGE = { driver: 'hue', config: { host: '10.0.0.2', key: 'k' } };

/** The state after these actions, from outside edit mode. */
const after = (...actions: EditorAction[]) : EditorState => actions.reduce(editorReducer, NOT_EDITING);
const ids = (state: EditorState, screen = 0) : string[] => state.draft!.dashboard.screens[screen]!.tiles.map((tile) => tile.id);
const tileIn = (draft: Draft, id: string) : ScreenTile => draft.dashboard.screens[0]!.tiles.find((tile) => tile.id === id)!;
const relabel = (id: string, label: string) : EditorAction => ({ type: 'edit', edit: (draft) => changeTile(draft, 0, { ...tileIn(draft, id), label } as ScreenTile) });

const BEGIN: EditorAction = { type: 'begin', dashboard: SAVED };

describe('edit mode\'s state', () => {
    it('starts on the saved dashboard, with nothing selected or open, and ends with nothing', () => {
        const editing = after(BEGIN);

        expect(editing.draft?.dashboard).toBe(SAVED);
        expect(editing).toMatchObject({ selectedId: undefined, dialog: undefined, question: undefined });
        expect(editorReducer(editing, { type: 'end' })).toBe(NOT_EDITING);
    });

    it('changes nothing outside edit mode', () => {
        expect(after(relabel('a', 'A'), { type: 'open', dialog: { kind: 'screens' } }, { type: 'select', id: 'a' })).toBe(NOT_EDITING);
    });

    it('makes each change from the working copy as it is then, not as a button saw it', () => {
        // Two duplicates in a row: the second copies from the first's result, so both stay.
        const duplicated = after(BEGIN, { type: 'duplicate', screenIndex: 0, id: 'a' }, { type: 'duplicate', screenIndex: 0, id: 'a' });

        expect(ids(duplicated)).toHaveLength(4);
        expect(ids(duplicated)).toContain(duplicated.selectedId);
        expect(['a', 'b']).not.toContain(duplicated.selectedId);
    });

    it('keeps the state as it is for a change that changes nothing', () => {
        const editing = after(BEGIN);

        expect(editorReducer(editing, { type: 'edit', edit: (draft) => draft })).toBe(editing);
    });

    it('adds a tile with its dialog open; Cancel takes it away again, and keeps a connection made in the dialog (C-6)', () => {
        const added = after(BEGIN, { type: 'addTile', screenIndex: 0, tileType: 'value' });
        const id = added.selectedId!;

        expect(ids(added)).toContain(id);
        expect(added.dialog).toMatchObject({ kind: 'tile', id, isNew: true, before: { dashboard: SAVED } });

        const canceled = after(BEGIN, { type: 'addTile', screenIndex: 0, tileType: 'value' }, { type: 'edit', edit: (draft) => setConnection(draft, 'bridge', BRIDGE) }, { type: 'cancelTile' });

        expect(ids(canceled)).toEqual(['a', 'b']);
        expect(canceled.draft!.dashboard.connections.bridge).toEqual(BRIDGE);
        expect(canceled).toMatchObject({ selectedId: undefined, dialog: undefined });
    });

    it('opens a tile\'s dialog on the working copy as it is; Done keeps its changes, Cancel puts the tile back', () => {
        const opened = after(BEGIN, relabel('b', 'Before'), { type: 'openTile', screenIndex: 0, id: 'a' });

        expect(opened.dialog).toMatchObject({ kind: 'tile', id: 'a', isNew: false });
        expect(opened.dialog?.kind === 'tile' && tileIn(opened.dialog.before, 'b').label).toBe('Before');

        const done = [relabel('a', 'Changed'), { type: 'close' } as const].reduce(editorReducer, opened);

        expect(tileIn(done.draft!, 'a').label).toBe('Changed');
        expect(done).toMatchObject({ selectedId: 'a', dialog: undefined });

        const canceled = [relabel('a', 'Changed'), { type: 'cancelTile' } as const].reduce(editorReducer, opened);

        expect(tileIn(canceled.draft!, 'a').label).toBe('a');
        expect(tileIn(canceled.draft!, 'b').label).toBe('Before');
        // The tile stays selected: it was there before the dialog.
        expect(canceled).toMatchObject({ selectedId: 'a', dialog: undefined });
    });

    it('asks before deleting, and a question that is dismissed changes nothing', () => {
        const asked = after(BEGIN, { type: 'select', id: 'a' }, { type: 'ask', question: { kind: 'deleteTile', id: 'a' } });

        expect(asked.question).toEqual({ kind: 'deleteTile', id: 'a' });
        expect(editorReducer(asked, { type: 'dismiss' })).toMatchObject({ question: undefined, selectedId: 'a', draft: asked.draft });

        const deleted = [{ type: 'edit', edit: (draft: Draft) => deleteTiles(draft, 0, new Set(['a'])) } as const, { type: 'select', id: undefined } as const, { type: 'dismiss' } as const].reduce(editorReducer, asked);

        expect(ids(deleted)).toEqual(['b']);
        expect(deleted).toMatchObject({ question: undefined, selectedId: undefined });
    });

    it('closes a dialog and its question as they are, keeping the working copy (a dialog that failed)', () => {
        const opened = after(BEGIN, { type: 'openTile', screenIndex: 0, id: 'a' }, relabel('a', 'Changed'), { type: 'ask', question: { kind: 'deleteScreen', index: 1 } });
        const closed = editorReducer(opened, { type: 'close' });

        expect(closed).toMatchObject({ dialog: undefined, question: undefined, selectedId: 'a' });
        expect(tileIn(closed.draft!, 'a').label).toBe('Changed');
    });

    it('writes a change of a tile dialog\'s forms, and of the tile itself, to the tile as it is then', () => {
        const opened = after(BEGIN, { type: 'openTile', screenIndex: 0, id: 'a' }, relabel('a', 'Changed elsewhere'));
        const iconed = editorReducer(opened, { type: 'editTile', update: (tile) => ({ ...tile, titleIcon: 'lamp' }) });

        expect(tileIn(iconed.draft!, 'a')).toMatchObject({ label: 'Changed elsewhere', titleIcon: 'lamp' });

        const changed = editorReducer(iconed, { type: 'tileForms', id: 'a', action: { kind: 'options', value: { icon: 'fan' } } });

        expect(tileIn(changed.draft!, 'a')).toMatchObject({ label: 'Changed elsewhere', titleIcon: 'lamp', options: { icon: 'fan' } });
        expect(changed.dialog?.kind === 'tile' && changed.dialog.forms.options.value).toEqual({ icon: 'fan' });
        // Another tile is not touched.
        expect(tileIn(changed.draft!, 'b')).toBe(tileIn(opened.draft!, 'b'));
    });

    it('starts a tile dialog\'s forms afresh from the tile as it is: a style picked, its JSON applied', () => {
        const opened = after(BEGIN, { type: 'openTile', screenIndex: 0, id: 'a' }, { type: 'tileForms', id: 'a', action: { kind: 'options', value: { icon: 'fan' } } });
        const underneath = editorReducer(opened, { type: 'edit', edit: (draft) => changeTile(draft, 0, { ...tileIn(draft, 'a'), options: { icon: 'lamp' } } as ScreenTile) });
        const restarted = editorReducer(underneath, { type: 'restartForms' });

        expect(restarted.dialog?.kind === 'tile' && restarted.dialog.forms).toMatchObject({ starts: 1, options: { value: { icon: 'lamp' } } });
    });

    it('drops a late change of a tile dialog\'s forms once that dialog has closed, also when another is open', () => {
        const closed = after(BEGIN, { type: 'openTile', screenIndex: 0, id: 'a' }, { type: 'close' });
        const other = editorReducer(closed, { type: 'openTile', screenIndex: 0, id: 'b' });
        const late: EditorAction = { type: 'tileForms', id: 'a', action: { kind: 'options', value: { icon: 'fan' } } };

        expect(editorReducer(closed, late)).toBe(closed);
        expect(editorReducer(other, late)).toBe(other);
    });

    it('does nothing for Cancel when no tile\'s dialog is open', () => {
        const editing = after(BEGIN, { type: 'open', dialog: { kind: 'screens' } });

        expect(editorReducer(editing, { type: 'cancelTile' })).toBe(editing);
    });
});

import { describe, expect, it } from 'vitest';
import { parseDashboard, writeDashboard, type Dashboard } from '@tilez/model';
import { changeTile, replaceTileJson, type Draft } from '../../src/editing/dashboard_edits.ts';
import { checkTileText, tileInFile, tileText } from '../../src/editing/tile_json.ts';

// A tile's JSON in the editor (tile-json.md TJ-2 to TJ-4).

const TEXT = `${JSON.stringify(
    {
        schemaVersion: 4,
        grid: { columns: 12, rows: 8 },
        connections: { hub: { driver: 'hubitat', config: { host: 'hub.test', appId: 1, token: 't' } } },
        screens: [
            {
                name: 'Main',
                tiles: [
                    { type: 'light', id: 'lamp', label: 'Lamp', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: 'hub', params: { device: '7' } } },
                    { type: 'text', id: 'note', label: 'Note', layout: { x: 3, y: 1, width: 2, height: 2 }, options: { text: 'Hello' } },
                ],
            },
        ],
    },
    null,
    2,
)}\n`;

function draftOf(text: string) : Draft {
    const parsed = parseDashboard(text);
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return { dashboard: parsed.dashboard, origins: new Map() };
}

function saved(draft: Draft) : Dashboard {
    const parsed = parseDashboard(writeDashboard(TEXT, draft.dashboard, draft.origins));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

const noteOf = (dashboard: Dashboard) => dashboard.screens[0]!.tiles.find((tile) => tile.id === 'note')!;

describe("a tile's JSON (tile-json.md)", () => {
    it('shows the tile as the file holds it, with the edits so far, without its id (TJ-2)', () => {
        const draft = draftOf(TEXT);
        const edited = changeTile(draft, 0, { ...noteOf(draft.dashboard), label: 'Memo' });
        const at = tileInFile(TEXT, edited.dashboard, edited.origins, 'note')!;

        expect(at).toMatchObject({ screen: 0, index: 1 });
        expect(at.json).toEqual({ type: 'text', label: 'Memo', layout: { x: 3, y: 1, width: 2, height: 2 }, options: { text: 'Hello' } });
        expect(JSON.parse(tileText(at))).toEqual(at.json);
    });

    it('takes a valid tile, and places the problems of one that is not (TJ-3)', () => {
        const draft = draftOf(TEXT);
        const at = tileInFile(TEXT, draft.dashboard, draft.origins, 'note')!;

        expect(checkTileText(tileText(at), at)).toMatchObject({ ok: true });

        // Not JSON.
        const broken = checkTileText('{ "type": "text", ', at);
        expect(broken.ok).toBe(false);
        expect(!broken.ok && broken.problems[0]!.message).toMatch(/^Not JSON/);

        // A place outside the grid: marked at its "x".
        const outside = '{\n  "type": "text",\n  "layout": { "x": 0, "y": 1, "width": 2, "height": 2 }\n}\n';
        const result = checkTileText(outside, at);
        expect(result.ok).toBe(false);
        expect(!result.ok && outside.slice(result.problems[0]!.from, result.problems[0]!.to)).toBe('0');

        // What it refers to is checked too: a connection the dashboard does not have.
        const unknown = checkTileText('{ "type": "light", "layout": { "x": 3, "y": 1, "width": 2, "height": 2 }, "dataSource": { "connection": "nowhere", "params": { "device": "1" } } }', at);
        expect(unknown.ok).toBe(false);

        // A key a text tile does not have, marked where it is (TJ-7).
        const misspelled = '{\n  "type": "text",\n  "layout": { "x": 3, "y": 1, "width": 2, "height": 2 },\n  "options": { "text": "Hi", "textSize": 28 }\n}\n';
        const unknownKey = checkTileText(misspelled, at);
        expect(unknownKey.ok).toBe(false);
        expect(!unknownKey.ok && unknownKey.problems[0]!.message).toBe('options.textSize: a text tile has no such key');
        // Marked at its value, as every problem is at its path.
        expect(!unknownKey.ok && misspelled.slice(unknownKey.problems[0]!.from, unknownKey.problems[0]!.to)).toBe('28');

        // Its id stays.
        expect(checkTileText('{ "type": "text", "id": "other", "layout": { "x": 3, "y": 1, "width": 2, "height": 2 } }', at).ok).toBe(false);
    });

    it('applies it into the working copy, the type and place too, and Save writes it as typed (TJ-4)', () => {
        const draft = draftOf(TEXT);
        const json = { type: 'light', label: 'Desk', layout: { x: 5, y: 3, width: 2, height: 2 }, dataSource: { connection: 'hub', params: { device: '9' } } };
        const replaced = replaceTileJson(draft, 0, 'note', json);
        const tile = noteOf(replaced.dashboard);

        expect(tile).toMatchObject({ id: 'note', type: 'light', label: 'Desk', layout: { x: 5, y: 3, width: 2, height: 2 } });
        expect(noteOf(saved(replaced))).toMatchObject({ id: 'note', type: 'light', label: 'Desk', layout: { x: 5, y: 3 } });

        const file = JSON.parse(writeDashboard(TEXT, replaced.dashboard, replaced.origins)) as { screens: { tiles: Record<string, unknown>[] }[] };
        expect(file.screens[0]!.tiles[1]).toEqual({ type: 'light', id: 'note', label: 'Desk', layout: { x: 5, y: 3, width: 2, height: 2 }, dataSource: { connection: 'hub', params: { device: '9' } } });

        // The forms' later edits go on top of it.
        const relabeled = changeTile(replaced, 0, { ...tile, label: 'Desk lamp' });
        expect(noteOf(saved(relabeled)).label).toBe('Desk lamp');
    });
});

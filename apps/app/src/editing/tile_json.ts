import { parseDashboard, unknownTileKeys, writeDashboard, type Dashboard, type TileOrigin } from '@tilez/model';
import { placeIssues, type IssuePlace } from '../admin/json_places.ts';

// A tile's JSON in the editor (tile-json.md TJ-2, TJ-3, TJ-7): the tile as the dashboard file would hold it
// after Save, without its id (which stays), and a check of what is typed: the tile is put into the
// file in its place and the whole file is checked, so that what it refers to is checked too. The
// problems are placed in the tile's own text.

type Json = Record<string, unknown>;

const isRecord = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The tile in the file: where it is, and the file around it. */
export interface TileInFile {
    readonly id: string;
    readonly screen: number;
    readonly index: number;
    readonly file: Readonly<Json>;
    /** The tile as the file holds it, without its id. */
    readonly json: Readonly<Json>;
}

/** The tile `id` in the stored file with the edits so far written into it, as Save would. */
export function tileInFile(storedText: string, dashboard: Dashboard, origins: ReadonlyMap<string, TileOrigin>, id: string) : TileInFile | undefined {
    const file: unknown = JSON.parse(writeDashboard(storedText, dashboard, origins));
    const screens = isRecord(file) && Array.isArray(file.screens) ? file.screens : [];

    for (const [screen, each] of screens.entries()) {
        const tiles: unknown[] = isRecord(each) && Array.isArray(each.tiles) ? each.tiles : [];
        const index = tiles.findIndex((tile) => isRecord(tile) && tile.id === id);

        if (index >= 0 && isRecord(file)) {
            const { id: _id, ...json } = tiles[index] as Json;

            return { id, screen, index, file, json };
        }
    }

    return undefined;
}

/** The text the editor starts with. */
export const tileText = (at: TileInFile) : string => `${JSON.stringify(at.json, null, 2)}\n`;

export type TileCheck = { readonly ok: true; readonly json: Json } | { readonly ok: false; readonly problems: readonly IssuePlace[] };

/** Where `JSON.parse` stopped, from its message ("… at position 42"), or the end. */
function syntaxPlace(text: string, error: unknown) : IssuePlace {
    const message = error instanceof Error ? error.message : String(error);
    const position = /position (\d+)/.exec(message);
    const from = position ? Math.min(Number(position[1]), text.length) : text.length;

    return { from, to: Math.min(from + 1, text.length), message: `Not JSON: ${message}` };
}

/**
 * The file's problems with the tile in place, as places in the tile's text: a problem of the tile
 * by its path within it, any other at its start, saying where it is.
 */
function tileIssues(issues: readonly string[], at: TileInFile) : string[] {
    const prefixes = [`screens.${at.screen}.tiles.${at.index}`, `screens[${at.screen}].tiles[${at.index}]`];

    return issues.map((issue) => {
        for (const prefix of prefixes) {
            if (!issue.startsWith(prefix)) {
                continue;
            }

            // The tile's label in parentheses only says which tile it is.
            const rest = issue.slice(prefix.length).replace(/^ \([^)]*\)/, '');

            if (rest.startsWith('.')) {
                return rest.slice(1);
            }

            if (rest.startsWith(': ')) {
                return rest.slice(2);
            }
        }

        return `Elsewhere in the dashboard, ${issue}`;
    });
}

/** What is typed, checked as the tile in its place in the file (TJ-3). */
export function checkTileText(text: string, at: TileInFile) : TileCheck {
    let typed: unknown;
    try {
        typed = JSON.parse(text);
    } catch (error) {
        return { ok: false, problems: [syntaxPlace(text, error)] };
    }

    if (!isRecord(typed)) {
        return { ok: false, problems: [{ from: 0, to: text.length, message: 'A tile is a JSON object: { "type": …, "layout": … }' }] };
    }

    // Its id stays (TJ-2): one typed is a mistake rather than a wish.
    if ('id' in typed) {
        return { ok: false, problems: placeIssues(text, ['id: a tile keeps its id; leave it out']) };
    }

    const screens = (at.file.screens as unknown[]).map((screen, index) => {
        if (index !== at.screen || !isRecord(screen) || !Array.isArray(screen.tiles)) {
            return screen;
        }

        return { ...screen, tiles: screen.tiles.map((tile, tileIndex) => (tileIndex === at.index ? { ...typed, id: at.id } : tile)) };
    });
    const parsed = parseDashboard({ ...at.file, screens });
    // A key no tile of its type has, which the file would keep and the tile ignore (TJ-7): a misspelling.
    const kind = typeof typed.type === 'string' ? `a ${typed.type} tile` : 'a tile';
    const unknown = unknownTileKeys(typed).map((path) => `${path}: ${kind} has no such key`);
    const issues = [...unknown, ...(parsed.ok ? [] : tileIssues(parsed.issues, at))];

    return issues.length === 0 ? { ok: true, json: typed } : { ok: false, problems: placeIssues(text, issues) };
}

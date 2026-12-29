import { describe, expect, it } from 'vitest';
import { deleteStyle, parseDashboard, renameStyle, stylePresetsFor, withTileStyles, writeDashboard, type Dashboard, type Grid, type ScreenTile } from '@tilez/model';
import {
    addScreen,
    addSourceTiles,
    addTile,
    changeDashboard,
    changeScreen,
    changeTile,
    copyTileInto,
    dashboardFileFrom,
    setTileStyle,
    setBackground,
    setGrid,
    deleteScreen,
    deleteTiles,
    duplicateTile,
    firstFreePlace,
    hasSourceTile,
    isScreenNameFree,
    keepNewConnections,
    moveScreen,
    moveToScreen,
    newScreenName,
    reorderTile,
    setConnection,
    tapsTo,
    type Draft,
} from '../../src/editing/dashboard_edits.ts';

const light = (id: string, x: number, y: number, width = 2, height = 2) : Record<string, unknown> => ({
    type: 'light',
    id,
    label: id,
    layout: { x, y, width, height },
    dataSource: { connection: 'hub', params: { device: id } },
});

/** A dashboard file with these tiles on its first screen, and an empty second screen. */
function file(grid: Record<string, unknown>, tiles: Record<string, unknown>[]) : string {
    return `${JSON.stringify(
        {
            schemaVersion: 1,
            grid,
            connections: { hub: { driver: 'hubitat', config: { host: 'hub.test', appId: 1, token: 't' } } },
            screens: [{ name: 'Main', icon: 'house', tiles }, { name: 'Other', tiles: [] }],
        },
        null,
        2,
    )}\n`;
}

function draftOf(text: string) : Draft {
    const parsed = parseDashboard(text);
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return { dashboard: parsed.dashboard, origins: new Map() };
}

const FIXED = { columns: 48, rows: 48 };
const PHONE = { columns: 4 };
const tiles = (draft: Draft, screen = 0) : ScreenTile[] => draft.dashboard.screens[screen]!.tiles;
const places = (draft: Draft, screen = 0) : string[] => tiles(draft, screen).map((tile) => `${tile.id}@${tile.layout.x},${tile.layout.y},${tile.layout.width}x${tile.layout.height}`);

/** Save as the app does, and parse again: the result must be a valid dashboard. */
function saved(text: string, draft: Draft) : Dashboard {
    const parsed = parseDashboard(writeDashboard(text, draft.dashboard, draft.origins));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

describe('tiles from a setup flow (driver-setup DS-6)', () => {
    const rooms = [
        { type: 'light' as const, label: 'Living room', connection: 'hub', params: { kind: 'room', item: 'r1' } },
        { type: 'light' as const, label: 'Kitchen', connection: 'hub', params: { kind: 'room', item: 'r2' } },
    ];

    it('adds a tile for each thing, labeled with its name and reading it, at free places', () => {
        const text = file(FIXED, [light('a', 1, 1)]);
        const draft = addSourceTiles(draftOf(text), 0, rooms);
        const added = tiles(draft).slice(1);

        expect(added.map((tile) => [tile.type, tile.label, tile.type === 'group' ? undefined : tile.dataSources.primary?.connection, tile.type === 'group' ? undefined : tile.dataSources.primary?.params])).toEqual([
            ['light', 'Living room', 'hub', { kind: 'room', item: 'r1' }],
            ['light', 'Kitchen', 'hub', { kind: 'room', item: 'r2' }],
        ]);
        expect(new Set(tiles(draft).map((tile) => `${tile.layout.x},${tile.layout.y}`)).size).toBe(3);
        expect(saved(text, draft).screens[0]!.tiles.map((tile) => tile.label)).toEqual(['a', 'Living room', 'Kitchen']);
    });

    it('makes a video tile read its source, not an address typed in (video-hls.md VH-2)', () => {
        const camera = { type: 'video' as const, label: 'G3 Flex', connection: 'homey', params: { device: 'c1', capability: 'video:snapshot' } };
        const draft = addSourceTiles(draftOf(file(FIXED, [])), 0, [camera]);
        const [tile] = tiles(draft);

        expect(tile?.type === 'video' ? [tile.options, tile.dataSources.primary?.params] : undefined).toEqual([{ source: 'primary' }, camera.params]);
    });

    it('gives a value tile the unit and number format the driver gives, kept when saved (DS-9)', () => {
        const text = file(FIXED, []);
        const voltage = { type: 'value' as const, label: 'Sensor Voltage', connection: 'hub', params: { entity: 'sensor/Sensor Voltage' }, options: { unit: 'V', numberFormat: '0.000' } };
        const draft = addSourceTiles(draftOf(text), 0, [voltage]);
        const [tile] = tiles(draft);
        const [kept] = saved(text, draft).screens[0]!.tiles;

        expect(tile?.type === 'value' ? [tile.options.unit, tile.options.numberFormat] : undefined).toEqual(['V', '0.000']);
        expect(kept?.type === 'value' ? [kept.options.unit, kept.options.numberFormat] : undefined).toEqual(['V', '0.000']);
    });

    it('knows a thing that has a tile on the screen already', () => {
        const draft = addSourceTiles(draftOf(file(FIXED, [])), 0, rooms.slice(0, 1));
        const screen = draft.dashboard.screens[0]!;

        expect(hasSourceTile(screen, 'hub', { kind: 'room', item: 'r1' })).toBe(true);
        expect(hasSourceTile(screen, 'hub', { kind: 'room', item: 'r2' })).toBe(false);
        expect(hasSourceTile(screen, 'other', { kind: 'room', item: 'r1' })).toBe(false);
    });
});

describe('adding tiles', () => {
    it('puts a new tile at the first free place of a fixed grid, at its default size', () => {
        const text = file(FIXED, [light('a', 1, 1, 10, 10)]);
        const { draft, id } = addTile(draftOf(text), 0, 'value');

        expect(id).toBe('value-1');
        expect(places(draft)).toEqual(['a@1,1,10x10', 'value-1@11,1,7x8']);
        expect(saved(text, draft).screens[0]!.tiles[1]).toMatchObject({ type: 'value', id: 'value-1', label: 'Value' });
    });

    it('puts it below the last tile on a scrolling grid', () => {
        const text = file(PHONE, [light('a', 1, 1, 4, 2)]);
        const { draft } = addTile(draftOf(text), 0, 'light');

        expect(places(draft)).toEqual(['a@1,1,4x2', 'light-1@1,3,1x1']);
    });

    it('makes every type valid before it has data, and writes it short', () => {
        const text = file(FIXED, []);
        let draft = draftOf(text);
        for (const type of ['value', 'light', 'switch', 'action', 'graph', 'table', 'thermostat', 'solar', 'video', 'group'] as const) {
            draft = addTile(draft, 0, type).draft;
        }

        expect(saved(text, draft).screens[0]!.tiles).toHaveLength(10);
        expect(JSON.parse(writeDashboard(text, draft.dashboard, draft.origins)).screens[0].tiles[0]).toEqual({ type: 'value', id: 'value-1', label: 'Value', layout: { x: 1, y: 1, width: 7, height: 8 } });
    });

    it('gives a new tile the style picked, linked, and its size (tile-styles.md TY-6, TY-10, TY-13), the style added to the dashboard\'s', () => {
        const text = file(PHONE, []);
        const trend = stylePresetsFor('value').find((style) => style.id === 'trend-behind');
        const { draft } = addTile(draftOf(text), 0, 'value', { preset: trend, span: { width: 4, height: 2 } });

        expect(places(draft)).toEqual(['value-1@1,1,4x2']);
        expect(tiles(draft)[0]).toMatchObject({ styleName: 'Spark behind', options: { sparkline: { placement: 'behind', fill: true } } });
        expect(tiles(draft)[0]?.style).toBeUndefined();
        expect(draft.dashboard.tileStyles).toEqual([{ name: 'Spark behind', type: 'value', shape: 'wide', style: trend?.style, options: trend?.options }]);

        const written = saved(text, draft);
        expect(written.screens[0]!.tiles[0]).toMatchObject({ styleName: 'Spark behind', layout: { width: 4, height: 2 }, options: { sparkline: { placement: 'behind', fill: true } } });
        expect(JSON.parse(writeDashboard(text, draft.dashboard, draft.origins)).screens[0].tiles[0].options).toBeUndefined();
    });

    it('gives a new tile no style of its own with "The dashboard\'s"', () => {
        const { draft } = addTile(draftOf(file(PHONE, [])), 0, 'value', { preset: undefined, span: { width: 2, height: 2 } });

        expect(tiles(draft)[0]?.style).toBeUndefined();
        expect(tiles(draft)[0]?.styleName).toBeUndefined();
    });

    it('makes a new tile smaller on a full fixed grid, of about its shape, and over others only where not a cell is free', () => {
        // Four 4 × 4 tiles fill an 8 × 8 grid but for a 2 × 2 corner.
        const text = file({ columns: 8, rows: 8 }, [light('a', 1, 1, 4, 4), light('b', 5, 1, 4, 4), light('c', 1, 5, 4, 4), light('d', 5, 5, 2, 4), light('e', 7, 7, 2, 2)]);
        const added = addTile(draftOf(text), 0, 'value', { preset: undefined, span: { width: 4, height: 2 } });

        expect(added.covers).toBe(false);
        expect(places(added.draft).at(-1)).toBe('value-1@7,5,2x1');

        const full = file({ columns: 2, rows: 2 }, [light('a', 1, 1, 2, 2)]);
        const over = addTile(draftOf(full), 0, 'value', { preset: undefined, span: { width: 2, height: 2 } });
        expect(over.covers).toBe(true);
        expect(places(over.draft).at(-1)).toBe('value-1@1,1,2x2');
    });

    it('makes a new tile no less than half its size: a gap of a cell between tiles takes none (the owner, 2026-11-23)', () => {
        // A 16 × 16 grid full but for the column between two tiles.
        const text = file({ columns: 16, rows: 16 }, [light('a', 1, 1, 8, 16), light('b', 10, 1, 7, 16)]);
        const added = addTile(draftOf(text), 0, 'value', { preset: undefined, span: { width: 4, height: 4 } });

        expect(added.covers).toBe(true);
        expect(places(added.draft).at(-1)).toBe('value-1@1,1,4x4');

        // A place of half its size it takes.
        const roomy = file({ columns: 16, rows: 16 }, [light('a', 1, 1, 8, 16), light('b', 11, 1, 6, 16)]);
        const smaller = addTile(draftOf(roomy), 0, 'value', { preset: undefined, span: { width: 4, height: 4 } });

        expect(smaller.covers).toBe(false);
        expect(places(smaller.draft).at(-1)).toBe('value-1@9,1,2x2');
    });

    it('finds a free place among tiles', () => {
        const placed = [light('a', 1, 1, 4, 4), light('b', 5, 1, 4, 4)].map((tile) => draftOf(file({ columns: 8, rows: 8 }, [tile])).dashboard.screens[0]!.tiles[0]!);

        expect(firstFreePlace(placed, { width: 4, height: 4 }, { columns: 8, rows: 8 })).toEqual({ x: 1, y: 5 });
        expect(firstFreePlace(placed, { width: 8, height: 8 }, { columns: 8, rows: 8 })).toEqual({ x: 1, y: 1 });
    });
});

describe('the dashboard\'s named styles (tile-styles.md TY-13)', () => {
    const living = { name: 'Living room', type: 'value' as const, style: { radius: 14 }, options: { unitSize: 80 } };
    const text = file(PHONE, [{ type: 'value', id: 'v', label: 'V', layout: { x: 1, y: 1, width: 2, height: 2 }, styleName: 'Living room', dataSource: { connection: 'hub', params: { device: 'v' } } }, light('l', 3, 1)]);
    const withLiving = (draft: Draft) : Draft => changeDashboard(draft, (dashboard) => withTileStyles(dashboard, [living]));

    it('reach the tiles that name them, and are saved with the dashboard', () => {
        const added = withLiving(draftOf(text));

        expect(tiles(added)[0]).toMatchObject({ styleName: 'Living room', options: { unitSize: 80 } });
        expect(saved(text, added).tileStyles).toEqual([living]);
    });

    it('are renamed on the tiles that have them', () => {
        const renamed = changeDashboard(withLiving(draftOf(text)), (dashboard) => renameStyle(dashboard, 'value', 'Living room', 'Lounge'));

        expect(renamed.dashboard.tileStyles?.map((style) => style.name)).toEqual(['Lounge']);
        expect(tiles(renamed)[0]?.styleName).toBe('Lounge');
    });

    it('are deleted, the tiles that had them keeping their look without the name, and gone from the file when none is left', () => {
        const deleted = changeDashboard(withLiving(draftOf(text)), (dashboard) => deleteStyle(dashboard, 'value', 'Living room'));

        expect(deleted.dashboard.tileStyles).toBeUndefined();
        expect(tiles(deleted)[0]).toMatchObject({ style: { radius: 14 }, options: { unitSize: 80 } });
        expect(tiles(deleted)[0]?.styleName).toBeUndefined();
        expect(saved(text, deleted).tileStyles).toBeUndefined();
        expect(saved(text, deleted).screens[0]!.tiles[0]).toMatchObject({ style: { radius: 14 }, options: { unitSize: 80 } });
    });
});

describe('duplicating and deleting', () => {
    it('puts a copy beside the tile, with a new id, written as the original', () => {
        const text = file(FIXED, [light('a', 1, 1, 4, 4)]);
        const { draft, id } = duplicateTile(draftOf(text), 0, 'a');

        expect(places(draft)).toEqual(['a@1,1,4x4', 'light-1@5,1,4x4']);
        expect(saved(text, draft).screens[0]!.tiles[1]).toMatchObject({ id, dataSources: { primary: { params: { device: 'a' } } } });
    });

    it('puts a copy that does not fit beside the tile at the first free place', () => {
        // a is hemmed in by b on the right and c below; the first free place is right of b.
        const text = file({ columns: 12, rows: 12 }, [light('a', 1, 1, 4, 4), light('b', 5, 1, 4, 4), light('c', 1, 5, 4, 4)]);

        expect(places(duplicateTile(draftOf(text), 0, 'a').draft)).toEqual(['a@1,1,4x4', 'light-1@9,1,4x4', 'b@5,1,4x4', 'c@1,5,4x4']);
    });

    it('copies a group, a box with a title', () => {
        const text = file(FIXED, [{ type: 'group', id: 'g', label: 'Lights', layout: { x: 1, y: 1, width: 6, height: 6 } }]);
        const { draft, id } = duplicateTile(draftOf(text), 0, 'g');

        expect(id).toBe('group-1');
        expect(saved(text, draft).screens[0]!.tiles[1]).toEqual({ type: 'group', id: 'group-1', label: 'Lights', layout: { x: 7, y: 1, width: 6, height: 6 } });
    });

    it('puts the copy below on a scrolling grid, pushing the rest down', () => {
        const text = file(PHONE, [light('a', 1, 1, 4, 1), light('b', 1, 2, 4, 1)]);

        expect(places(duplicateTile(draftOf(text), 0, 'a').draft)).toEqual(['a@1,1,4x1', 'light-1@1,2,4x1', 'b@1,3,4x1']);
    });

    it('deletes, and closes the rows left empty on a scrolling grid', () => {
        const text = file(PHONE, [light('a', 1, 1, 4, 1), light('b', 1, 2, 4, 1), light('c', 1, 3, 4, 1)]);

        expect(places(deleteTiles(draftOf(text), 0, new Set(['b'])))).toEqual(['a@1,1,4x1', 'c@1,2,4x1']);
    });

    it('leaves a fixed grid as it is', () => {
        const text = file(FIXED, [light('a', 1, 1), light('b', 1, 10)]);

        expect(places(deleteTiles(draftOf(text), 0, new Set(['a'])))).toEqual(['b@1,10,2x2']);
    });
});

describe('moving to another screen', () => {
    it('takes the tile off one screen and puts it at the first free place of the other', () => {
        const text = file(FIXED, [light('a', 5, 5)]);
        const draft = moveToScreen(draftOf(text), 0, 'a', 1);
        const again = moveToScreen(addTile(draft, 0, 'light').draft, 0, 'light-1', 1);

        expect(places(again, 1)).toEqual(['a@1,1,2x2', 'light-1@3,1,4x5']);

        expect(places(draft, 0)).toEqual([]);
        expect(places(draft, 1)).toEqual(['a@1,1,2x2']);
        expect(saved(text, draft).screens[1]!.tiles[0]).toMatchObject({ id: 'a', label: 'a' });
    });
});

describe('order', () => {
    it('draws a tile above or below the others by its place in the list', () => {
        const text = file(FIXED, [light('a', 1, 1, 4, 4), light('b', 2, 2, 4, 4), light('c', 3, 3, 4, 4)]);

        expect(tiles(reorderTile(draftOf(text), 0, 'a', 'front')).map((tile) => tile.id)).toEqual(['b', 'c', 'a']);
        expect(tiles(reorderTile(draftOf(text), 0, 'c', 'back')).map((tile) => tile.id)).toEqual(['c', 'a', 'b']);
        expect(tiles(reorderTile(draftOf(text), 0, 'x', 'front')).map((tile) => tile.id)).toEqual(['a', 'b', 'c']);
    });
});

describe('screens', () => {
    it('adds, renames, gives an icon, moves and deletes screens, never the last', () => {
        const text = file(FIXED, [light('a', 1, 1)]);
        let draft = addScreen(draftOf(text), 'Garden', 'tree');
        draft = changeScreen(draft, 1, { name: 'Upstairs', icon: 'stairs' });
        draft = moveScreen(draft, 2, -1);

        expect(draft.dashboard.screens.map((screen) => `${screen.name}:${screen.icon ?? ''}`)).toEqual(['Main:house', 'Garden:tree', 'Upstairs:stairs']);

        draft = changeScreen(draft, 2, { icon: undefined });
        expect(draft.dashboard.screens[2]!.icon).toBeUndefined();

        const written = saved(text, draft);
        expect(written.screens.map((screen) => screen.name)).toEqual(['Main', 'Garden', 'Upstairs']);
        expect(written.screens[1]!.tiles).toEqual([]);

        draft = deleteScreen(deleteScreen(deleteScreen(draft, 2), 1), 0);
        expect(draft.dashboard.screens.map((screen) => screen.name)).toEqual(['Main']);
    });

    it('keeps names unique and not empty, and names a new screen with a number no screen has (TA-5)', () => {
        let draft = draftOf(file(FIXED, [light('a', 1, 1)]));

        expect(changeScreen(draft, 1, { name: 'Main' }).dashboard.screens[1]!.name).toBe('Other');
        expect(changeScreen(draft, 1, { name: '' }).dashboard.screens[1]!.name).toBe('Other');
        expect(isScreenNameFree(draft.dashboard, 'Main')).toBe(false);
        expect(isScreenNameFree(draft.dashboard, 'Main', 0)).toBe(true);

        draft = changeScreen(draft, 1, { name: 'Screen 3' });
        expect(newScreenName(draft.dashboard)).toBe('Screen 4');
    });

    it('carries a rename over to the taps that go to the screen, and takes them away with a deleted screen (TA-5)', () => {
        const text = file(FIXED, [
            { type: 'value', id: 'v', layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: 'hub', params: {} }, tap: { kind: 'screen', screen: 'Other' } },
            { type: 'value', id: 'w', layout: { x: 3, y: 1, width: 2, height: 2 }, dataSource: { connection: 'hub', params: {} }, tap: { kind: 'screen', screen: 'Main' } },
        ]);
        let draft = draftOf(text);
        expect(tapsTo(draft.dashboard, 'Other')).toBe(1);

        draft = changeScreen(draft, 1, { name: 'Garden' });
        expect(tiles(draft).map((tile) => tile.type !== 'group' && tile.tap)).toEqual([{ kind: 'screen', screen: 'Garden' }, { kind: 'screen', screen: 'Main' }]);
        expect(saved(text, draft).screens[0]!.tiles[0]).toMatchObject({ tap: { kind: 'screen', screen: 'Garden' } });

        draft = deleteScreen(draft, 1);
        expect(tiles(draft)[0]).not.toHaveProperty('tap');
        expect(tiles(draft)[1]).toMatchObject({ tap: { kind: 'screen', screen: 'Main' } });
    });
});

describe('changing a tile (E6a)', () => {
    it('keeps its place, and Save writes a new tile with its title and data in the short form', () => {
        const text = file(FIXED, [light('a', 1, 1, 10, 10)]);
        const added = addTile(draftOf(text), 0, 'switch');
        const tile = tiles(added.draft).find((each) => each.id === added.id)!;
        const changed = changeTile(added.draft, 0, {
            ...tile,
            label: 'Fan',
            titleIcon: 'fan',
            layout: { x: 30, y: 30, width: 1, height: 1 },
            dataSources: { primary: { connection: 'hub', params: { device: '7', attribute: 'switch' } } },
        } as ScreenTile);

        expect(places(changed)).toEqual(['a@1,1,10x10', 'switch-1@11,1,4x5']);
        expect(JSON.parse(writeDashboard(text, changed.dashboard, changed.origins)).screens[0].tiles[1]).toEqual({
            type: 'switch',
            id: 'switch-1',
            label: 'Fan',
            titleIcon: 'fan',
            layout: { x: 11, y: 1, width: 4, height: 5 },
            dataSource: { connection: 'hub', params: { device: '7', attribute: 'switch' } },
        });
    });

    it("writes an action's command from the dialog", () => {
        const text = file(FIXED, []);
        const added = addTile(draftOf(text), 0, 'action');
        const tile = tiles(added.draft)[0]!;
        if (tile.type !== 'action') {
            throw new Error('not an action');
        }
        const changed = changeTile(added.draft, 0, { ...tile, options: { ...tile.options, command: 'push', argument: 2 }, dataSources: { primary: { connection: 'hub', params: { device: '3' } } } });

        expect(saved(text, changed).screens[0]!.tiles[0]).toMatchObject({ options: { command: 'push', argument: 2 }, dataSources: { primary: { connection: 'hub', params: { device: '3' } } } });
    });
});

describe('canceling a tile\'s dialog', () => {
    const BRIDGE = { driver: 'hue', config: { host: '10.0.0.2', key: 'k' } };

    it('puts the tile back, and keeps a connection made in the dialog (C-6)', () => {
        const before = draftOf(file(FIXED, [light('a', 1, 1)]));
        const tile = tiles(before)[0]!;
        const edited = setConnection(changeTile(before, 0, { ...tile, label: 'Changed' } as ScreenTile), 'bridge', BRIDGE);
        const canceled = keepNewConnections(before, edited);

        expect(tiles(canceled)[0]!.label).toBe('a');
        expect(canceled.dashboard.connections).toEqual({ ...before.dashboard.connections, bridge: BRIDGE });
    });

    it('gives the working copy from before when the dialog made no connection', () => {
        const before = draftOf(file(FIXED, [light('a', 1, 1)]));
        const tile = tiles(before)[0]!;

        expect(keepNewConnections(before, changeTile(before, 0, { ...tile, label: 'Changed' } as ScreenTile))).toBe(before);
    });
});

describe('the style for every tile (TS-2, tile-styles.md TY-15)', () => {
    it('sets what is given as the dashboard\'s defaults for every tile, and drops them when nothing is left', () => {
        const draft = draftOf(file(FIXED, []));
        const styled = setTileStyle(draft, { background: '#202020', padding: 8, text: undefined });

        expect(styled.dashboard.tileStyles).toEqual([{ style: { background: '#202020', padding: 8 }, options: {} }]);
        expect(setTileStyle(styled, {}).dashboard).not.toHaveProperty('tileStyles');
    });
});

describe("the dashboard's grid and background (§5.11, DS-2 to DS-4, issue #35)", () => {
    it('makes the grid larger, never smaller than saved, and keeps the tiles in their cells', () => {
        const text = file(FIXED, [{ id: 'a', type: 'value', layout: { x: 3, y: 5, width: 6, height: 4 } }]);
        const draft = draftOf(text);
        const larger = setGrid(draft, { columns: 64, rows: 60 }, draft.dashboard.grid);

        expect(larger.dashboard.grid).toEqual({ columns: 64, rows: 60 });
        expect(tiles(larger)[0]!.layout).toEqual({ x: 3, y: 5, width: 6, height: 4 });
        expect(setGrid(larger, { columns: 40, rows: 30 }, draft.dashboard.grid).dashboard.grid).toEqual({ columns: 48, rows: 48 });
        expect(saved(text, larger).grid).toEqual({ columns: 64, rows: 60 });
    });

    it("sets the margin and spacing, and a scrolling grid's columns", () => {
        const draft = draftOf(file({ columns: 4 }, []));
        const set = setGrid(draft, { columns: 6, margin: 0, spacing: 10 }, draft.dashboard.grid);

        expect(set.dashboard.grid).toEqual({ columns: 6, margin: 0, spacing: 10 });
        expect(setGrid(set, { columns: 6 }, draft.dashboard.grid).dashboard.grid).toEqual({ columns: 6 });
    });

    it('sets the background and drops it when cleared', () => {
        const draft = draftOf(file(FIXED, []));
        const dark = setBackground(draft, '#101820');

        expect(dark.dashboard.background).toBe('#101820');
        expect(setBackground(dark, undefined).dashboard).not.toHaveProperty('background');
    });
});

describe('a new group (dashboard-editor spec §5.9, QT-2)', () => {
    it('starts as a frame, no background and a thin gray border, and is saved so', () => {
        const text = file(FIXED, []);
        const { draft, id } = addTile(draftOf(text), 0, 'group');
        const frame = { background: 'none', border: '#3a3a3a', borderWidth: 1 };

        expect(draft.dashboard.screens[0]!.tiles.find((tile) => tile.id === id)?.style).toEqual(frame);
        expect(saved(text, draft).screens[0]!.tiles.find((tile) => tile.id === id)?.style).toEqual(frame);
    });
});

describe('copying a tile to another dashboard (L-14)', () => {
    const HUB = { driver: 'hubitat', config: { host: 'hub.test', appId: 1, token: 't' } };
    const tablet = file(FIXED, [light('a', 10, 20, 6, 4)]);
    const tileA = draftOf(tablet).dashboard.screens[0]!.tiles[0]!;

    /** The target written with the copy, as the app writes it, and parsed again. */
    function copied(target: string, screenIndex = 0, tile = tileA, connections: Record<string, typeof HUB> = { hub: HUB }) : Dashboard {
        const copy = copyTileInto(draftOf(target).dashboard, screenIndex, tile, connections);
        const parsed = parseDashboard(writeDashboard(target, copy.dashboard, copy.origins));
        if (!parsed.ok) {
            throw new Error(parsed.issues.join('; '));
        }

        return parsed.dashboard;
    }

    it('puts it below the last tile of a scrolling grid, square and as wide as the grid', () => {
        const phone = file(PHONE, [light('p', 1, 1, 4, 2)]);
        const screen = copied(phone).screens[0]!;

        expect(screen.tiles.map((tile) => `${tile.id}@${tile.layout.x},${tile.layout.y},${tile.layout.width}x${tile.layout.height}`)).toEqual(['p@1,1,4x2', 'a@1,3,4x4']);
    });

    it('puts it at the top left of a fixed grid at its own size, smaller only where the grid is', () => {
        expect(copied(file(FIXED, [light('b', 1, 1)])).screens[0]!.tiles[1]!.layout).toEqual({ x: 1, y: 1, width: 6, height: 4 });
        expect(copied(file({ columns: 4, rows: 3 }, [])).screens[0]!.tiles[0]!.layout).toEqual({ x: 1, y: 1, width: 4, height: 3 });
    });

    it('reuses a connection with the same driver and configuration, whatever its name', () => {
        const target = file(PHONE, []).replace('"hub":', '"house":');
        const result = copied(target);

        expect(Object.keys(result.connections)).toEqual(['house']);
        expect(result.screens[0]!.tiles[0]).toMatchObject({ dataSources: { primary: { connection: 'house', params: { device: 'a' } } } });
    });

    it('adds a connection the target does not have, under a free name if its own is taken', () => {
        const other = { driver: 'hubitat', config: { host: 'other.test', appId: 2, token: 'u' } };
        const result = copied(file(PHONE, []), 0, tileA, { hub: other });

        expect(result.connections).toEqual({ hub: HUB, 'hub-2': other });
        expect(result.screens[0]!.tiles[0]).toMatchObject({ dataSources: { primary: { connection: 'hub-2' } } });
    });

    it('keeps the tile\'s id unless the target has it, onto the screen chosen, written short', () => {
        const target = file(FIXED, [light('a', 1, 1)]);
        const result = copied(target, 1);

        expect(result.screens[0]!.tiles.map((tile) => tile.id)).toEqual(['a']);
        expect(result.screens[1]!.tiles.map((tile) => tile.id)).toEqual(['light-1']);
        const copy = copyTileInto(draftOf(target).dashboard, 1, tileA, { hub: HUB });
        expect(JSON.parse(writeDashboard(target, copy.dashboard, copy.origins)).screens[1].tiles[0]).toEqual({ type: 'light', id: 'light-1', label: 'a', layout: { x: 1, y: 1, width: 6, height: 4 }, dataSource: { connection: 'hub', params: { device: 'a' } } });
    });

    it('copies a group, a box with a title', () => {
        const group = draftOf(file(FIXED, [{ type: 'group', id: 'g', label: 'Lights', layout: { x: 5, y: 5, width: 6, height: 6 } }])).dashboard.screens[0]!.tiles[0]!;

        expect(copied(file(PHONE, []), 0, group).screens[0]!.tiles[0]).toEqual({ type: 'group', id: 'g', label: 'Lights', layout: { x: 1, y: 1, width: 4, height: 4 } });
    });
});
describe('a new dashboard made from another (settings DB-3a)', () => {
    const tablet = file(FIXED, [
        light('c', 1, 10, 6, 4),
        { type: 'group', id: 'g', label: 'Lights', layout: { x: 1, y: 1, width: 20, height: 20 } },
        light('b', 10, 1, 6, 4),
        light('a', 1, 1, 6, 4),
    ]);
    const made = (text: string, grid: Grid) : Dashboard => {
        const parsed = parseDashboard(dashboardFileFrom(text, grid));
        if (!parsed.ok) {
            throw new Error(parsed.issues.join('; '));
        }

        return parsed.dashboard;
    };
    const layouts = (dashboard: Dashboard) : string[] => dashboard.screens[0]!.tiles.map((tile) => `${tile.id}@${tile.layout.x},${tile.layout.y},${tile.layout.width}x${tile.layout.height}`);

    it('copies a dashboard on the same grid as it is', () => {
        expect(dashboardFileFrom(tablet, { columns: 48, rows: 48 })).toBe(tablet);
        const phone = file(PHONE, [light('a', 1, 1)]);
        expect(dashboardFileFrom(phone, { columns: 4 })).toBe(phone);
    });

    it('stacks the tiles on a scrolling grid, top to bottom and left to right, as wide as the grid and half as high', () => {
        const dashboard = made(tablet, { columns: 5 });

        expect(dashboard.grid).toEqual({ columns: 5 });
        expect(layouts(dashboard)).toEqual(['a@1,1,5x3', 'b@1,4,5x3', 'c@1,7,5x3']);
        expect(dashboard.screens[1]).toMatchObject({ name: 'Other', tiles: [] });
        expect(dashboard.connections).toHaveProperty('hub');
    });

    it('places them on another fixed grid at their size, at the first free place, else the top left', () => {
        expect(layouts(made(tablet, { columns: 12, rows: 8 }))).toEqual(['a@1,1,6x4', 'b@7,1,6x4', 'c@1,5,6x4']);
        expect(layouts(made(tablet, { columns: 6, rows: 4 }))).toEqual(['a@1,1,6x4', 'b@1,1,6x4', 'c@1,1,6x4']);
        expect(layouts(made(file(PHONE, [light('a', 1, 1, 4, 4)]), { columns: 3, rows: 3 }))).toEqual(['a@1,1,3x3']);
    });

    it('staggers the tiles that find no free place, a diagonal at a time (the owner, 2026-10-19)', () => {
        const crowded = file(FIXED, [light('big', 1, 1, 12, 12), ...['a', 'b', 'c', 'd', 'e'].map((id, n) => light(id, 1 + n, 20, 9, 9))]);

        // big fills the grid; a and b go down the first diagonal, c starts the next one a column right, and so on.
        expect(layouts(made(crowded, { columns: 10, rows: 10 }))).toEqual(['big@1,1,10x10', 'a@1,1,9x9', 'b@2,2,9x9', 'c@2,1,9x9', 'd@1,1,9x9', 'e@2,2,9x9']);
    });

    it('keeps the tiles as the file writes them', () => {
        const written = JSON.parse(dashboardFileFrom(tablet, { columns: 4 }));

        expect(written.grid).toEqual({ columns: 4 });
        expect(written.screens[0].tiles[0]).toEqual({ type: 'light', id: 'a', label: 'a', layout: { x: 1, y: 1, width: 4, height: 2 }, dataSource: { connection: 'hub', params: { device: 'a' } } });
    });
});
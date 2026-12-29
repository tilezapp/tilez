import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_DASHBOARD_TEMPLATES, applyDashboardTemplate, parseDashboard, tileStylesReplacedBy, tilesWithOwnStyle, type Dashboard, type DashboardTemplate } from '../src/index.ts';

// Dashboard style templates (style-templates.md SY-6 to SY-8).

const STYLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles');
const layout = { x: 1, y: 1, width: 2, height: 2 };

function dashboard(extra: Record<string, unknown> = {}, tiles: unknown[] = []) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8, margin: 2, spacing: 3 }, screens: [{ name: 'Main', tiles }], ...extra }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

const plainTile = { type: 'text', layout, options: { text: 'Plain' } };
const ownTile = { type: 'text', layout: { ...layout, x: 3 }, style: { background: '#ff0000' }, options: { text: 'Own' } };
const namedTile = { type: 'value', layout: { ...layout, x: 5 }, styleName: 'card', style: { radius: 14 }, dataSource: { connection: 'demo', params: { device: 'd' } }, options: { color: '#00ff00' } };
const group = { type: 'group', layout: { ...layout, y: 3 }, style: { border: '#ffffff' } };

const template: DashboardTemplate = {
    id: 'test',
    name: 'Test',
    background: '#101010',
    grid: { spacing: 12 },
    tileStyles: [{ style: { background: '#202020', radius: 9 }, options: {} }, { name: 'Big', type: 'value', style: { radius: 20 }, options: {} }],
};

describe('dashboard style templates (style-templates.md SY-6, SY-7)', () => {
    it('are the files under styles/dashboards, Classic first, each named by its id', () => {
        const files = readdirSync(path.join(STYLES, 'dashboards')).sort();

        expect(BUILT_IN_DASHBOARD_TEMPLATES[0]?.id).toBe('classic');
        expect(BUILT_IN_DASHBOARD_TEMPLATES.map((each) => `${each.id}.json`).sort()).toEqual(files);
        expect(BUILT_IN_DASHBOARD_TEMPLATES[0]).toEqual({ id: 'classic', name: 'Classic', description: expect.any(String), grid: { margin: 8, spacing: 10 } });
    });

    it('replaces the background, the margin and spacing and the defaults; the grid\'s cells stay', () => {
        const applied = applyDashboardTemplate(dashboard({ background: '#000000', tileStyles: [{ style: { title: '#ffffff', padding: 4 } }, { type: 'text', style: { padding: 2 } }] }), template);

        expect(applied.background).toBe('#101010');
        expect(applied.grid).toEqual({ columns: 12, rows: 8, spacing: 12 });
        // Its defaults replace the dashboard's, the text tiles' too.
        expect(applied.tileStyles?.filter((style) => style.name === undefined)).toEqual([{ style: { background: '#202020', radius: 9 }, options: {} }]);
    });

    it('takes away what the template leaves out, back to the defaults', () => {
        const applied = applyDashboardTemplate(dashboard({ background: '#09131d', tileStyles: [{ style: { radius: 10 } }] }), { id: 'empty', name: 'Empty' });

        expect(applied.background).toBeUndefined();
        expect(applied.tileStyles).toBeUndefined();
        expect(applied.grid).toEqual({ columns: 12, rows: 8 });
        expect('background' in applied).toBe(false);
    });

    it('gives Classic its own margin and spacing, and the defaults for the rest (the owner, 2026-11-30)', () => {
        const applied = applyDashboardTemplate(dashboard({ background: '#09131d', tileStyles: [{ style: { radius: 10 } }] }), BUILT_IN_DASHBOARD_TEMPLATES[0]!);

        expect(applied.grid).toEqual({ columns: 12, rows: 8, margin: 8, spacing: 10 });
        expect(applied.background).toBeUndefined();
        expect(applied.tileStyles).toBeUndefined();
    });

    it('adds its tile styles, replacing one of the same name for the same type', () => {
        const own = [{ name: 'big', type: 'value', style: { radius: 2 }, options: {} }, { name: 'Big', type: 'text', style: {}, options: {} }, { name: 'Mine', type: 'value', style: {}, options: {} }];
        const before = dashboard({ tileStyles: own });

        expect(tileStylesReplacedBy(before, template)).toEqual(['big']);
        expect(applyDashboardTemplate(before, template).tileStyles?.map((style) => `${style.type}:${style.name}`)).toEqual(['undefined:undefined', 'text:Big', 'value:Mine', 'value:Big']);
    });

    it('counts the tiles with a style of their own, groups too, and clears them only when asked (QSY-2)', () => {
        const before = dashboard({ connections: { demo: { driver: 'demo', config: {} } } }, [plainTile, ownTile, namedTile, group]);

        expect(tilesWithOwnStyle(before)).toBe(3);

        const kept = applyDashboardTemplate(before, template);
        expect(tilesWithOwnStyle(kept)).toBe(3);

        // Following: what the template sets goes (a background, a radius); a border it does not set stays, and a named style.
        const cleared = applyDashboardTemplate(before, template, { clearOwnStyles: true });
        const [plain, own, named, box] = cleared.screens[0]!.tiles;
        expect(plain?.style).toBeUndefined();
        expect(own?.style).toBeUndefined();
        expect(named).toMatchObject({ styleName: 'card' });
        expect(named?.style).toBeUndefined();
        expect(box?.style).toEqual({ border: '#ffffff' });
        // Its options stay: they are the tile's, not the dashboard's.
        expect(named).toMatchObject({ options: { color: '#00ff00' } });
    });

    it("lets tiles follow only where the template sets something: a gauge's look stays (issue #50)", () => {
        const gauge = { type: 'value', layout, style: { gaugeStyle: 'tank', background: '#123456', iconPosition: 'top-left' }, dataSource: { connection: 'demo', params: { device: 'd' } }, options: { color: '#00ff00', gauge: { max: 20 } } };
        const named = { type: 'value', layout: { ...layout, x: 3 }, styleName: 'Dial', dataSource: { connection: 'demo', params: { device: 'd' } } };
        const styles = [
            { name: 'Dial', type: 'value', style: { gaugeStyle: 'marker', background: '#333333' } },
            { name: 'Spare', type: 'value', style: { background: '#444444' } },
        ];
        const before = dashboard({ connections: { demo: { driver: 'demo', config: {} } }, tileStyles: styles }, [gauge, named]);
        const outline = BUILT_IN_DASHBOARD_TEMPLATES.find((each) => each.id === 'outline')!;

        const followed = applyDashboardTemplate(before, outline, { clearOwnStyles: true });
        const [first, second] = followed.screens[0]!.tiles;

        expect(first?.style).toEqual({ gaugeStyle: 'tank', iconPosition: 'top-left' });
        expect(first).toMatchObject({ options: { color: '#00ff00', gauge: { max: 20 } } });
        // The named style stays, without what the template sets; one no tile has is left as it is.
        expect(second).toMatchObject({ styleName: 'Dial' });
        expect(followed.tileStyles?.find((style) => style.name === 'Dial')?.style).toEqual({ gaugeStyle: 'marker' });
        expect(followed.tileStyles?.find((style) => style.name === 'Spare')?.style).toEqual({ background: '#444444' });
    });

    it("lets a tile's own option go where the template's defaults for its type set it", () => {
        const tile = { type: 'value', layout, dataSource: { connection: 'demo', params: { device: 'd' } }, style: { radius: 3 }, options: { color: '#00ff00', unit: 'W' } };
        const before = dashboard({ connections: { demo: { driver: 'demo', config: {} } } }, [tile]);
        const colored: DashboardTemplate = { id: 'colored', name: 'Colored', tileStyles: [{ type: 'value', style: {}, options: { color: '#ff00ff' } }] };

        const followed = applyDashboardTemplate(before, colored, { clearOwnStyles: true }).screens[0]!.tiles[0];
        expect(followed).toMatchObject({ style: { radius: 3 }, options: { color: '#ff00ff', unit: 'W' } });

        const kept = applyDashboardTemplate(before, colored).screens[0]!.tiles[0];
        expect(kept).toMatchObject({ options: { color: '#00ff00' } });
    });
});

import { describe, expect, it } from 'vitest';
import { parseDashboard, readTileStyleFile, type Dashboard } from '@tilez/model';
import type { StyleLibraryState } from '../../src/data/style_library.ts';
import { hasStyleChoice } from '../../src/editing/tile_style_picker.tsx';

// Whether adding a tile asks for its style (tile-styles.md TY-6).

function dashboard(tileStyles: unknown[] = []) : Dashboard {
    const parsed = parseDashboard(JSON.stringify({ schemaVersion: 4, grid: { columns: 12, rows: 8 }, tileStyles, screens: [{ name: 'Main', tiles: [] }] }));

    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard;
}

const library = (...types: string[]) : StyleLibraryState => ({
    status: 'ready',
    library: { tileStyles: types.map((type) => readTileStyleFile({ id: type, file: { name: `Library ${type}`, order: 1, types: [type], style: { radius: 3 }, options: {} } })), dashboardTemplates: [] },
});
const EMPTY = library();

describe('hasStyleChoice', () => {
    it('is for a value tile, by its built-in styles, and not for the types without any', () => {
        expect(hasStyleChoice('value', dashboard(), EMPTY)).toBe(true);

        for (const type of ['switch', 'light', 'text', 'clock', 'group'] as const) {
            expect(hasStyleChoice(type, dashboard(), EMPTY), type).toBe(false);
        }
    });

    it('is for a type the dashboard has a named style for, or for every type; a default is no choice', () => {
        expect(hasStyleChoice('switch', dashboard([{ name: 'Mine', type: 'switch', style: { radius: 3 }, options: {} }]), EMPTY)).toBe(true);
        expect(hasStyleChoice('text', dashboard([{ name: 'Mine', type: 'switch', style: { radius: 3 }, options: {} }]), EMPTY)).toBe(false);
        expect(hasStyleChoice('group', dashboard([{ name: 'Any', style: { radius: 3 }, options: {} }]), EMPTY)).toBe(true);
        expect(hasStyleChoice('switch', dashboard([{ type: 'switch', style: { radius: 3 }, options: {} }]), EMPTY)).toBe(false);
    });

    it('is for a type the library has a style for, also where the dashboard picked that one before', () => {
        expect(hasStyleChoice('switch', dashboard(), library('switch'))).toBe(true);
        expect(hasStyleChoice('switch', dashboard([{ name: 'Library switch', type: 'switch', style: { radius: 3 }, options: {} }]), library('switch'))).toBe(true);
        expect(hasStyleChoice('text', dashboard(), library('switch'))).toBe(false);
    });

    it('does not wait for the library, nor need it', () => {
        expect(hasStyleChoice('switch', dashboard(), { status: 'loading' })).toBe(false);
        expect(hasStyleChoice('switch', dashboard(), { status: 'failed', reason: 'offline' })).toBe(false);
        expect(hasStyleChoice('value', dashboard(), { status: 'loading' })).toBe(true);
    });
});

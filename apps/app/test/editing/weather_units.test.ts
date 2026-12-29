import { describe, expect, it } from 'vitest';
import { parseDashboard, writeDashboard, type Connection, type ScreenTile } from '@tilez/model';
import { renameConnection, setConnection, type Draft } from '../../src/editing/dashboard_edits.ts';

// The units of a Tilez weather connection's tiles, when it is changed to the other system.

const weather = (units?: string) : Connection => ({ driver: 'casa-weather', config: units === undefined ? {} : { units } });
const layout = { x: 1, y: 1, width: 4, height: 4 };
const reads = (connection: string, value: string) : Record<string, unknown> => ({ connection, params: { read: 'current', value } });
const TILES = [
    { type: 'value', id: 'temperature', label: 'Outside', layout, dataSource: reads('weather', 'temperature'), options: { unit: '°C' } },
    { type: 'value', id: 'own-words', label: 'Wind', layout: { ...layout, x: 5 }, dataSource: reads('weather', 'wind'), options: { unit: 'an hour' } },
    { type: 'value', id: 'indoors', label: 'Inside', layout: { ...layout, x: 9 }, dataSource: reads('house', 'temperature'), options: { unit: '°C' } },
    {
        type: 'value',
        id: 'gauge',
        label: 'Wind and inside',
        layout: { ...layout, x: 13 },
        dataSources: { value: reads('weather', 'wind'), inside: reads('house', 'temperature'), rain: reads('weather', 'rain') },
        options: { source: 'value', unit: 'km/h', gauge: { max: 100, secondary: { source: 'inside', unit: '°C' }, more: [{ source: 'rain', unit: 'mm' }] } },
    },
];
const FILE = JSON.stringify({ schemaVersion: 4, grid: { columns: 48, rows: 48 }, connections: { weather: weather(), house: { driver: 'demo', config: {} } }, screens: [{ name: 'Main', tiles: TILES }] });

function draft() : Draft {
    const parsed = parseDashboard(FILE);

    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return { dashboard: parsed.dashboard, origins: new Map() };
}

const tileOf = (from: Draft, id: string) : ScreenTile => from.dashboard.screens[0]!.tiles.find((tile) => tile.id === id)!;
const optionsOf = (from: Draft, id: string) : Record<string, unknown> => (tileOf(from, id) as unknown as { options: Record<string, unknown> }).options;

describe('the units of a weather connection\'s tiles', () => {
    it('follow the connection to imperial, beside its sources only, and back', () => {
        const before = draft();
        const imperial = setConnection(before, 'weather', weather('imperial'));

        expect(optionsOf(imperial, 'temperature').unit).toBe('°F');
        expect(optionsOf(imperial, 'gauge')).toMatchObject({ unit: 'mph', gauge: { secondary: { unit: '°C' }, more: [{ unit: 'in' }] } });
        // Words of the user's own, and another connection's tile, stay.
        expect(tileOf(imperial, 'own-words')).toBe(tileOf(before, 'own-words'));
        expect(tileOf(imperial, 'indoors')).toBe(tileOf(before, 'indoors'));

        const back = setConnection(imperial, 'weather', weather('metric'));

        expect(back.dashboard.screens).toEqual(before.dashboard.screens);
    });

    it('are saved, also with the connection renamed at once', () => {
        const renamed = setConnection(renameConnection(draft(), 'weather', 'outdoors'), 'outdoors', weather('imperial'));
        const saved = JSON.parse(writeDashboard(FILE, renamed.dashboard, renamed.origins)) as { screens: { tiles: { id: string; options: { unit: string } }[] }[] };

        expect(saved.screens[0]!.tiles.find((tile) => tile.id === 'temperature')!.options.unit).toBe('°F');
    });

    it('stay when something else of the connection changes, or when it is of another driver', () => {
        const before = draft();

        expect(setConnection(before, 'weather', { ...weather('metric'), config: { lang: 'nl' } }).dashboard.screens).toBe(before.dashboard.screens);
        expect(setConnection(before, 'weather', { driver: 'demo', config: { units: 'imperial' } }).dashboard.screens).toBe(before.dashboard.screens);
    });
});

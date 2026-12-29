import { describe, expect, it } from 'vitest';
import { ScreenTileSchema, type Tile, type TileOf } from '@tilez/model';
import { previewTileOf, sampleEnvironment } from '../../src/view/sample_environment.ts';
import type { TileEnvironment } from '../../src/view/tile_environment.ts';

const layout = { x: 1, y: 1, width: 2, height: 2 };
const tileOf = (json: Record<string, unknown>) : Tile => ScreenTileSchema.parse({ layout, ...json }) as Tile;
const LIVE_READINGS = [{ value: 99 }];

/** Live data for every source: what a dashboard's environment gives. */
const live: TileEnvironment = {
    useReadings: () => LIVE_READINGS,
    useReadingsList: (_tile, names) => names.map(() => LIVE_READINGS),
    useCommand: () => () => Promise.resolve(),
    useCommands: () => undefined,
    useStatus: () => ({ status: 'failing', failures: ['no connection'] }),
    locale: undefined,
    bridge: null,
};

describe('sample environment (tile-styles.md TY-5)', () => {
    const environment = sampleEnvironment(live);

    it('gives a tile without a source sample readings for its type, ending at the value shown', () => {
        const value = tileOf({ type: 'value' });
        const readings = environment.useReadings(value, 'primary');

        expect(readings?.at(-1)?.value).toBe(21.5);
        expect(readings?.length).toBeGreaterThan(20);
        expect(environment.useReadings(tileOf({ type: 'light' }), 'primary')).toEqual([{ value: { switch: 'on', level: 60 } }]);
        expect(environment.useReadings(tileOf({ type: 'switch' }), 'primary')).toEqual([{ value: true }]);
        expect(environment.useReadings(tileOf({ type: 'table', options: { columns: [{ label: '' }], rows: [] } }), 'primary')).toBeUndefined();
    });

    it('gives a thermostat its temperature, set point and mode, from one source or three', () => {
        const role = tileOf({ type: 'thermostat' });
        expect(environment.useReadingsList(role, ['primary', 'primary', 'primary'])[0]).toEqual([{ value: { temperature: 20.5, setpoint: 21, mode: 'heat', state: 'heating' } }]);

        const byValues = tileOf({ type: 'thermostat', options: { temperature: { source: 't' }, setpoint: { source: 's' }, mode: { source: 'm', command: 'mode' } } });
        expect(environment.useReadingsList(byValues, ['t', 's', 'm']).map((readings) => readings?.at(-1)?.value)).toEqual([20.5, 21, 'heat']);
    });

    it('gives a source the tile has its live readings, and its status', () => {
        const value = tileOf({ type: 'value', dataSource: { connection: 'demo', params: {} } });

        expect(environment.useReadings(value, 'primary')).toBe(LIVE_READINGS);
        expect(environment.useStatus(value).status).toBe('failing');
        expect(environment.useStatus(tileOf({ type: 'value' })).status).toBe('ok');
    });

    it('gives the same readings each time, so that views do not draw again', () => {
        const value = tileOf({ type: 'value' });

        expect(environment.useReadings(value, 'primary')).toBe(environment.useReadings(value, 'primary'));
    });
});

describe('a tile as a preview shows it (TY-5)', () => {
    it('has a title, and a value tile showing sample data a unit, and no style rules', () => {
        const value = tileOf({ type: 'value', options: { styleRules: [{ when: 'value > 1', text: '#ff0000' }] } }) as TileOf<'value'>;
        const shown = previewTileOf(value, 'Value');

        expect(shown.label).toBe('Value');
        expect(shown.options).toMatchObject({ unit: '°C', styleRules: [] });
        expect(shown.options.caption).toBeUndefined();
    });

    it('has a sample caption only for a style that styles it, and a gauge a style added around the sample', () => {
        const value = tileOf({ type: 'value', options: { gauge: { min: 0, max: 100 } } }) as TileOf<'value'>;
        const shown = previewTileOf(value, 'Value', true);

        expect(shown.options.caption).toBe('Comfortable');
        expect(shown.options.gauge).toMatchObject({ min: 10, max: 30 });
        expect(previewTileOf(tileOf({ type: 'value', options: { gauge: { min: 0, max: 50 } } }) as TileOf<'value'>, 'Value').options.gauge).toMatchObject({ min: 0, max: 50 });
    });

    it('keeps the title, unit and caption of a tile with data', () => {
        const value = tileOf({ type: 'value', label: 'Power', dataSource: { connection: 'demo', params: {} }, options: { unit: 'W' } }) as TileOf<'value'>;
        const shown = previewTileOf(value, 'Value');

        expect(shown.label).toBe('Power');
        expect(shown.options.unit).toBe('W');
        expect(shown.options.caption).toBeUndefined();
    });
});

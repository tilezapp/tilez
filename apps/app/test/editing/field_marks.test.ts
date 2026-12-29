import { describe, expect, it } from 'vitest';
import { parseDashboard, styleSourceOf, type Dashboard, type ScreenTile } from '@tilez/model';
import { styleSourceName, tileFieldMarks } from '../../src/editing/tile_options.tsx';
import { shownStyleKeys } from '../../src/editing/tile_style_fields.tsx';

// Which values a tile sets, and where the others come from (tile-editor.md TE-1, TE-2, TE-4, TE-5).

/** A dashboard with a value tile that sets a few options, a sparkline among them, and `tileStyles`. */
function withTemp(tileStyles: unknown[], options: Record<string, unknown> = {}) : { dashboard: Dashboard; tile: ScreenTile } {
    const parsed = parseDashboard(JSON.stringify({
        schemaVersion: 4,
        connections: { demo: { driver: 'demo', config: {} } },
        tileStyles,
        screens: [{
            name: 'Main',
            tiles: [{
                id: 'temp',
                type: 'value',
                label: 'TEMP',
                layout: { x: 1, y: 1, width: 2, height: 2 },
                dataSource: { connection: 'demo', params: { device: 'weather-station', value: 'temperature' } },
                options: { numberFormat: '0.0', unit: '°C', sparkline: { lineWidth: 3, fill: true, height: 35 }, ...options },
                style: { valueAlign: 'left', titleUppercase: false, titleAlign: 'left' },
            }],
        }],
    }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    const tile = parsed.dashboard.screens[0]?.tiles[0];
    if (!tile) {
        throw new Error('no tile');
    }

    return { dashboard: parsed.dashboard, tile };
}

describe('the marks on a tile\'s options (TE-1)', () => {
    it('marks what the tile sets, not what it gets from the defaults or the styles', () => {
        const { dashboard, tile } = withTemp([{ type: 'value', options: { unitPosition: 'below' } }]);
        const marks = tileFieldMarks(dashboard, tile, 'Value');

        expect(marks?.isSet(['numberFormat'])).toBe(true);
        expect(marks?.isSet(['unit'])).toBe(true);
        expect(marks?.isSet(['sparkline'])).toBe(true);
        expect(marks?.isSet(['sparkline', 'lineWidth'])).toBe(true);
        expect(marks?.isSet(['unitPosition'])).toBe(false);
        expect(marks?.isSet(['unitSize'])).toBe(false);
    });

    it('marks no data source: a style can\'t set one, so it is always the tile\'s', () => {
        const { dashboard, tile } = withTemp([], { sparkline: { source: 'primary' } });

        expect(tileFieldMarks(dashboard, tile, 'Value')?.isSet(['sparkline', 'source'])).toBe(false);
    });

    it('does not mark a value set back to what it would get anyway (TE-4)', () => {
        const { dashboard, tile } = withTemp([{ type: 'value', options: { unitPosition: 'below' } }], { unitPosition: 'below' });

        expect(tileFieldMarks(dashboard, tile, 'Value')?.isSet(['unitPosition'])).toBe(false);
    });

    it('says what a value not set comes to, and from where (TE-2)', () => {
        const { dashboard, tile } = withTemp([
            { type: 'value', options: { unitPosition: 'below' } },
            { name: 'Big', type: 'value', options: { unitSize: 150 } },
        ]);
        const marks = tileFieldMarks(dashboard, { ...tile, styleName: 'Big' } as ScreenTile, 'Value');

        expect(marks?.inherited(['unitPosition'])).toEqual({ value: 'below', source: 'value tiles\' style' });
        expect(marks?.inherited(['unitSize'])).toEqual({ value: 150, source: 'Big' });
        expect(marks?.inherited(['valueSize'])).toBeUndefined();
    });
});

describe('the tile style\'s sources and count (TE-2, TE-5)', () => {
    it('names the style a property comes from, the dashboard\'s for the style of every tile', () => {
        const { dashboard, tile } = withTemp([{ style: { radius: 10 } }, { type: 'value', style: { padding: 6 } }]);
        const name = (key: 'radius' | 'padding' | 'border') : string | undefined => {
            const entry = styleSourceOf(dashboard.tileStyles, tile, key);

            return entry ? styleSourceName(entry, 'Value', true) : undefined;
        };

        expect(name('radius')).toBe('Dashboard style');
        expect(name('padding')).toBe('Value tiles\' style');
        expect(name('border')).toBeUndefined();
    });

    it('counts what the Tile style screen shows: not the gauge\'s style, which is with the gauge', () => {
        expect(shownStyleKeys({ titleAlign: 'left', gaugeStyle: 'needle' }, false)).toEqual(['titleAlign']);
        expect(shownStyleKeys({ titleAlign: 'left', gaugeStyle: 'needle' }, true)).toEqual(['titleAlign', 'gaugeStyle']);
    });
});

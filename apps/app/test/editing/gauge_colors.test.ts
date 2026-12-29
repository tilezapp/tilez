import { describe, expect, it } from 'vitest';
import { readForm } from '@tilez/driver-sdk';
import { tileOptionsJsonSchema } from '@tilez/model';
import { coloringOf, withColoring } from '../../src/editing/tile_options.tsx';

// A gauge's colors in one row of the editor (issue #24): the coloring, then only what it uses.

describe('gauge colors', () => {
    it('reads the coloring as the drawing takes it: as set, else by thresholds, else one color, else the gradient', () => {
        expect(coloringOf({ coloring: 'single', thresholds: [{ from: 0, color: '#00ff00' }] })).toBe('single');
        expect(coloringOf({ thresholds: [{ from: 0, color: '#00ff00' }], color: '#3399ff' })).toBe('threshold');
        expect(coloringOf({ thresholds: [], color: '#3399ff' })).toBe('single');
        expect(coloringOf({ colors: 'green-blue' })).toBe('gradient');
    });

    it('drops what the other colorings had set when it is switched, so nothing unused stays', () => {
        const gauge = { max: 20, colors: 'green-blue', thresholds: [{ from: 10, color: '#ff0000' }], color: '#1e90ff', track: 'none' };

        expect(withColoring(gauge, 'gradient', 'red-green')).toEqual({ max: 20, colors: 'green-blue', track: 'none', coloring: 'gradient' });
        expect(withColoring(gauge, 'threshold', 'red-green')).toEqual({ max: 20, thresholds: [{ from: 10, color: '#ff0000' }], track: 'none', coloring: 'threshold' });
        expect(withColoring(gauge, 'single', 'red-green')).toEqual({ max: 20, color: '#1e90ff', track: 'none', coloring: 'single' });
    });

    it('starts one color from the gradient\'s first, the tile\'s or the default, as a color the file takes (not a named gradient\'s hsl)', () => {
        expect(withColoring({ max: 20, colors: ['#123456', '#abcdef'] }, 'single', 'red-green').color).toBe('#123456');
        expect(withColoring({ max: 20 }, 'single', ['#00ff00', '#0000ff']).color).toBe('#00ff00');
        expect(withColoring({ max: 20 }, 'single', 'red-green').color).toBe('#ff0000');
        expect(withColoring({ max: 20, colors: 'blue-red' }, 'single', 'red-green').color).toBe('#0000ff');
        expect(withColoring({ max: 20, colors: 'green-blue' }, 'single', 'red-green').color).toBe('#00ff00');
    });

    it('has the color fields and the coloring next to each other after the scale, the look last', () => {
        const value = readForm(tileOptionsJsonSchema('value')).fields.find((field) => field.name === 'gauge');
        const names = value?.kind === 'group' ? value.form.fields.map((field) => field.name) : [];

        expect(names.slice(0, 7)).toEqual(['min', 'max', 'colors', 'thresholds', 'coloring', 'color', 'track']);
        expect(names.at(-1)).toBe('look');
        const marked = value?.kind === 'group' ? value.form.fields.filter((field) => field.schema['x-in'] === 'gauge-colors').map((field) => field.name) : [];
        expect(marked).toEqual(['colors', 'thresholds', 'color', 'track']);
    });
});

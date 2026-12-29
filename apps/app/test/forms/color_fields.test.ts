import { describe, expect, it } from 'vitest';
import { tileOptionsJsonSchema } from '@tilez/model';
import { allowsNone, colorWords, colorsUsedIn, defaultLabelOf, gradientWords } from '../../src/forms/color_fields.tsx';

describe('the colors a dashboard uses', () => {
    it('finds each color once, at any depth, in lower case, and nothing that is not one', () => {
        expect(colorsUsedIn([{ options: { color: '#FF0000', colors: ['#00ff00', '#ff0000'] }, colors: { border: '#123' } }, { label: '#not-a-color' }])).toEqual(['#ff0000', '#00ff00', '#123']);
    });

    it('leaves out a border of "none" (issue #11)', () => {
        expect(colorsUsedIn({ colors: { border: 'none', background: '#80000000' } })).toEqual(['#80000000']);
    });
});

describe("a color's default", () => {
    it('is named as the default, also where the default is none', () => {
        // A palette's color by its name (editor-usability.md EU-30), one of one's own by its code.
        expect(defaultLabelOf('#151515', 'none')).toBe('Standard (tile background)');
        expect(defaultLabelOf('#1a2030', 'none')).toBe('Standard (#1a2030)');
        // A border, a title or icon background: "None" alone read as the explicit none.
        expect(defaultLabelOf(undefined, 'none')).toBe('Standard (none)');
        // A color that cannot be none, and has no default.
        expect(defaultLabelOf(undefined, undefined)).toBe('None');
    });
});

describe('a color in words (editor-usability.md EU-30)', () => {
    it('is its name where it is one of the palette\'s, whatever the case of its code, else its code', () => {
        expect(colorWords('#1E90FF')).toBe('Blue');
        expect(colorWords('#ffffe0')).toBe('Title yellow');
        expect(colorWords('#1a2030')).toBe('#1a2030');
    });
});

describe('a named gradient in words (editor-usability.md EU-30)', () => {
    it('goes from its first colors to its last', () => {
        expect(gradientWords('green-red')).toBe('Green to red');
        expect(gradientWords('red-yellow-green')).toBe('Red, yellow to green');
        expect(gradientWords('blue-yellow-red-green')).toBe('Blue, yellow, red to green');
    });
});

describe("a gauge's unfilled part", () => {
    it("is named the style's own when left out, and can be none", () => {
        expect(defaultLabelOf(undefined, 'none', "This gauge style's own")).toBe("Standard (this gauge style's own)");
        const gauge = (tileOptionsJsonSchema('value').properties as Record<string, { properties: Record<string, Record<string, unknown>> }>).gauge!;
        expect(allowsNone(gauge.properties.track!)).toBe(true);
        expect(gauge.properties.track!['x-none']).toBe("This gauge style's own");
        expect(allowsNone(gauge.properties.color!)).toBe(false);
    });
});

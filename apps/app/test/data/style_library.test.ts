import { describe, expect, it } from 'vitest';
import { stylesFor } from '@tilez/model';
import { libraryFrom } from '../../src/data/style_library.ts';

// The style library as the app reads Tilez Cloud's answer (style-templates.md SY-11).

const answer = {
    tileStyles: [
        { id: 'sunny', publishedAt: '2026-11-09T12:00:00Z', name: 'Sunny', order: 20, style: { titleAlign: 'left' }, options: {} },
        { id: 'big-unit', publishedAt: '2026-11-09T12:00:00Z', name: 'Big unit', order: 10, types: ['value'], style: {}, options: { unitSize: 200 } },
        // Not one the app can read: left out, not shown broken.
        { id: 'broken', name: 'Broken', order: 5, style: { radius: 'round' } },
        { name: 'No id', order: 1, style: {} },
    ],
    dashboardTemplates: [
        { id: 'dusk', publishedAt: '2026-11-09T12:00:00Z', name: 'Dusk', order: 20, background: '#000000' },
        { id: 'dawn', name: 'Dawn', order: 10, tileStyle: { background: '#fff4e0' } },
        { id: 'odd', name: 'Odd', order: 'first' },
    ],
};

describe('the style library, as the app reads it (SY-11)', () => {
    it('reads each file as its own, in their order, leaving out those it cannot read', () => {
        const library = libraryFrom(answer);

        expect(library.tileStyles.map((style) => style.id)).toEqual(['big-unit', 'sunny']);
        expect(library.dashboardTemplates.map((template) => [template.id, template.name])).toEqual([['dawn', 'Dawn'], ['dusk', 'Dusk']]);
        expect(library.dashboardTemplates[1]).not.toHaveProperty('publishedAt');
    });

    it('offers each tile style to the types it is for, as the built-in ones', () => {
        const library = libraryFrom(answer);

        expect(stylesFor(library.tileStyles, 'value').map((style) => style.id)).toEqual(['big-unit', 'sunny']);
        expect(stylesFor(library.tileStyles, 'switch').map((style) => [style.id, style.type])).toEqual([['sunny', 'switch']]);
    });

    it('reads nothing from an answer it does not understand', () => {
        expect(libraryFrom(undefined)).toEqual({ tileStyles: [], dashboardTemplates: [] });
        expect(libraryFrom({ tileStyles: 'none' })).toEqual({ tileStyles: [], dashboardTemplates: [] });
    });
});

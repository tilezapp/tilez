import { describe, expect, it } from 'vitest';
import { iconWords } from '../../src/ui/icon_glyph.tsx';

describe('an icon\'s name in words (editor-usability.md EU-30)', () => {
    it('is its identifier as words, the first one capitalized', () => {
        expect(iconWords('temperature-half')).toBe('Temperature half');
        expect(iconWords('house')).toBe('House');
        expect(iconWords('arrow_right-to-bracket')).toBe('Arrow right to bracket');
    });
});

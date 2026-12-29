import { describe, expect, it } from 'vitest';
import { movedBy } from '../../src/forms/move_buttons.tsx';

describe('moving a list item by one place (reordering.md RO-1)', () => {
    it('trades places with its neighbor, up or down', () => {
        expect(movedBy(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
        expect(movedBy(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    });

    it('leaves the list as it is past either end, and the given list untouched', () => {
        const items = ['a', 'b'];

        expect(movedBy(items, 0, -1)).toEqual(['a', 'b']);
        expect(movedBy(items, 1, 1)).toEqual(['a', 'b']);
        expect(movedBy(items, 0, 1)).toEqual(['b', 'a']);
        expect(items).toEqual(['a', 'b']);
    });
});

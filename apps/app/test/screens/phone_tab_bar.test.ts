import { describe, expect, it } from 'vitest';
import { tabBarLayout } from '../../src/screens/phone_tab_bar.tsx';

// The phone's tab bar (phone-navigation.md PN-3, PN-5).

describe('tabBarLayout', () => {
    it('has no tabs for a single screen, or none', () => {
        expect(tabBarLayout(1, 0)).toEqual({ shown: [], rest: [], isCurrentInMore: false });
        expect(tabBarLayout(0, 0)).toEqual({ shown: [], rest: [], isCurrentInMore: false });
    });

    it('has a tab for every screen up to five', () => {
        expect(tabBarLayout(2, 1)).toEqual({ shown: [0, 1], rest: [], isCurrentInMore: false });
        expect(tabBarLayout(5, 4)).toEqual({ shown: [0, 1, 2, 3, 4], rest: [], isCurrentInMore: false });
    });

    it('has the first four and More from six screens on', () => {
        expect(tabBarLayout(6, 2)).toEqual({ shown: [0, 1, 2, 3], rest: [4, 5], isCurrentInMore: false });
        expect(tabBarLayout(9, 0).rest).toEqual([4, 5, 6, 7, 8]);
    });

    it('marks More when the current screen is one of the rest', () => {
        expect(tabBarLayout(6, 4).isCurrentInMore).toBe(true);
        expect(tabBarLayout(6, 3).isCurrentInMore).toBe(false);
    });
});

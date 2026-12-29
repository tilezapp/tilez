import { describe, expect, it } from 'vitest';
import { findLegacyIcon } from '@tilez/tiles';
import { ICON_GROUPS } from '../../src/editing/icon_groups.ts';

describe('the icon pickers\' groups (editor-usability.md EU-31)', () => {
    it('are the spec\'s seven, each icon in the app\'s set and once in its group', async () => {
        expect(ICON_GROUPS.map((group) => group.title)).toEqual(['Rooms', 'Lights', 'Climate', 'Energy', 'Weather', 'Security', 'Devices']);

        for (const group of ICON_GROUPS) {
            expect(new Set(group.icons).size, group.title).toBe(group.icons.length);

            for (const name of group.icons) {
                expect(await findLegacyIcon(name), `${group.title}: ${name}`).toBeDefined();
            }
        }
    });
});

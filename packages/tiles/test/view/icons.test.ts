import { describe, expect, it } from 'vitest';
import freeIcons from '../../src/view/icon_sets/free_icons.json';
import type { IconSet } from '../../src/view/icon_sets/icon_set.ts';
import { STAND_INS } from '../../src/view/icon_sets/stand_ins.ts';
import { findLegacyIcon, indexOfIcons, searchIcons } from '../../src/view/icons.ts';

const free = indexOfIcons(freeIcons as unknown as IconSet);

describe('icons', () => {
    it('finds an icon by its name, an alias and its legacy name', async () => {
        const house = await findLegacyIcon('house');

        expect(house?.iconName).toBe('house');
        expect(await findLegacyIcon('home')).toBe(house);
        expect((await findLegacyIcon('solar_panel'))?.iconName).toBe('solar-panel');
        expect(await findLegacyIcon('no-such-icon')).toBeUndefined();
        expect(await findLegacyIcon(undefined)).toBeUndefined();
    });

    it('searches names by their words, shorter names first', async () => {
        const found = await searchIcons('house lock');

        expect(found[0]).toBe('house-lock');
        expect(await searchIcons(' ')).toEqual([]);
    });

    it('draws a stand-in only for a name the set lacks', () => {
        const set: IconSet = { icons: { sun: [512, 512, 'M0 0'], bolt: [448, 512, 'M1 1'], heat: [512, 512, 'M2 2'], fire: [448, 512, 'M3 3'] }, aliases: { zap: 'bolt' } };
        const index = indexOfIcons(set);

        expect(index.get('sun-bright')).toBe(index.get('sun'));
        expect(index.get('zap')).toBe(index.get('bolt'));
        expect(index.get('heat')?.icon[4]).toBe('M2 2');
    });

    it('has a free icon behind each stand-in', () => {
        for (const [name, standIn] of Object.entries(STAND_INS)) {
            expect(free.get(standIn), `${name} → ${standIn}`).toBeDefined();
        }
    });
});

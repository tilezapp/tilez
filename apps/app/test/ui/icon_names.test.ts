import { describe, expect, it } from 'vitest';
import { indexOfIcons } from '@tilez/tiles';
import freeIcons from '../../../../packages/tiles/src/view/icon_sets/free_icons.json?raw';

/** The source that names icons: the app with its demo, the tiles, and the drivers (the weather's). */
const SOURCES = {
    ...import.meta.glob('../../src/**/*.{ts,tsx,json}', { eager: true, query: '?raw', import: 'default' }),
    ...import.meta.glob('../../../../packages/{tiles,drivers}/src/**/*.{ts,tsx}', { eager: true, query: '?raw', import: 'default' }),
} as Record<string, string>;
/** Where source names an icon: `icon: 'x'`, `icon="x"` or `"icon": "x"`. */
const NAMED = /\b[iI]con"?\s*[:=]\s*\{?\s*["']([a-z][a-z0-9_-]*)["']/g;
/** Files that hold arrays of icon names instead. */
const LISTS = ['/editing/icon_groups.ts', '/drivers/src/weather.ts'];
const ARRAY = /\[('[a-z0-9-]+'(?:, '[a-z0-9-]+')+)\]/g;

function iconNames(text: string, isList: boolean) : string[] {
    if (isList) {
        return [...text.matchAll(ARRAY)].flatMap(([, listed]) => listed!.replaceAll('\'', '').split(', '));
    }

    return [...text.matchAll(NAMED)].map(([, name]) => name!.replace(/_/g, '-'));
}

describe('the icons the app names', () => {
    // The official builds draw Font Awesome Pro's; a build of the public code has the free set only.
    it('are all in the free set, or have a stand-in there', () => {
        const free = indexOfIcons(JSON.parse(freeIcons));
        const names = new Map<string, string>();

        for (const [file, text] of Object.entries(SOURCES)) {
            for (const name of iconNames(text, LISTS.some((list) => file.endsWith(list)))) {
                names.set(name, file);
            }
        }

        expect(names.size).toBeGreaterThan(80);
        expect([...names].filter(([name]) => !free.has(name))).toEqual([]);
    });
});

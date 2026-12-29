import { useEffect, useState } from 'react';
import type { IconDefinition } from '../elements/icon.ts';
import type { IconSet } from './icon_sets/icon_set.ts';
import { STAND_INS } from './icon_sets/stand_ins.ts';

// Legacy dashboards name icons as the legacy `AwesomeIcon` enum does (`home`, `solar_panel`,
// `sun_bright`). They are looked up by Font Awesome name or alias, in the regular style or in the light
// one, which the solar tile's quiet cross draws with (`icon_sets/`). The public code has Font Awesome
// Free, for both; the official builds put Font Awesome Pro in its place (apps/app/vite/icon_set.ts). A
// set is large (Pro's are nearly 3 MB each), so it is loaded on first use.

/** A classic Font Awesome style the app has. */
export type IconStyle = 'regular' | 'light';

const iconIndexes = new Map<IconStyle, Promise<Map<string, IconDefinition>>>();

async function loadIconSet(style: IconStyle) : Promise<IconSet> {
    const module = style === 'light' ? await import('./icon_sets/light.ts') : await import('./icon_sets/regular.ts');

    return module.default;
}

/** A set's icons by name and alias, with the stand-ins for the names it lacks. */
export function indexOfIcons(set: IconSet) : Map<string, IconDefinition> {
    const index = new Map<string, IconDefinition>();
    const addAlias = (alias: string, name: string) : void => {
        const icon = index.get(name);

        if (icon && !index.has(alias)) {
            index.set(alias, icon);
        }
    };

    for (const [name, [width, height, path]] of Object.entries(set.icons)) {
        index.set(name, { iconName: name, icon: [width, height, [], '', path] });
    }

    for (const [alias, name] of Object.entries(set.aliases)) {
        addAlias(alias, name);
    }

    for (const [missing, standIn] of Object.entries(STAND_INS)) {
        addAlias(missing, standIn);
    }

    return index;
}

function iconIndexOf(style: IconStyle) : Promise<Map<string, IconDefinition>> {
    let index = iconIndexes.get(style);
    if (!index) {
        index = loadIconSet(style).then(indexOfIcons);
        iconIndexes.set(style, index);
    }

    return index;
}

/** The icon for a legacy name (`solar_panel` becomes `solar-panel`) in `style`, or undefined. */
export async function findLegacyIcon(name: string | undefined, style: IconStyle = 'regular') : Promise<IconDefinition | undefined> {
    if (!name) {
        return undefined;
    }

    const index = await iconIndexOf(style);

    return index.get(name.replace(/_/g, '-').toLowerCase());
}

/**
 * Icon names that contain every word of `query` (Font Awesome names and aliases, `solar_panel`
 * written as `solar-panel`), each icon once, shorter names first; at most `limit`. For an icon picker.
 */
export async function searchIcons(query: string, limit = 60) : Promise<string[]> {
    const words = query.toLowerCase().replace(/_/g, '-').split(/[\s-]+/).filter((word) => word !== '');
    if (words.length === 0) {
        return [];
    }

    const index = await iconIndexOf('regular');
    const seen = new Set<IconDefinition>();
    const found: string[] = [];
    for (const [name, icon] of index) {
        if (seen.has(icon) || !words.every((word) => name.includes(word))) {
            continue;
        }
        seen.add(icon);
        found.push(icon.iconName);
    }

    return found.sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, limit);
}

/** React hook around `findLegacyIcon`; undefined until the icon is loaded or when it is unknown. */
export function useLegacyIcon(name: string | undefined, style: IconStyle = 'regular') : IconDefinition | undefined {
    const [icon, setIcon] = useState<IconDefinition>();

    useEffect(() => {
        let isCurrent = true;
        const load = async () : Promise<void> => {
            const found = await findLegacyIcon(name, style);
            if (isCurrent) {
                setIcon(found);
            }
        };
        void load();

        return () => {
            isCurrent = false;
        };
    }, [name, style]);

    return icon;
}

import { DRIVER_CATEGORIES, type DriverCategory } from '@tilez/driver-sdk';

// Drivers, or the connections that use them, listed in groups by what they connect to
// (driver-categories.md DC-4, DC-5): the categories in their order, then "Other" for those without
// one, each group sorted by name, empty groups left out.

export const DRIVER_CATEGORY_TITLES: Readonly<Record<DriverCategory, string>> = {
    hubs: 'Hubs',
    weather: 'Weather',
    energy: 'Energy',
    climate: 'Climate',
    database: 'Logged data',
};

export const OTHER_DRIVERS_TITLE = 'Other';

export interface DriverGroup<T> {
    readonly title: string;
    readonly items: readonly T[];
}

/** What an item is sorted and grouped by: a driver's manifest, or a connection's name with its driver's category. */
export interface Grouped {
    readonly name: string;
    readonly category?: DriverCategory | undefined;
}

export function groupByCategory<T>(items: readonly T[], manifestOf: (item: T) => Grouped) : DriverGroup<T>[] {
    const byName = [...items].sort((a, b) => manifestOf(a).name.localeCompare(manifestOf(b).name));
    const groups: DriverGroup<T>[] = [];

    for (const category of DRIVER_CATEGORIES) {
        const inCategory = byName.filter((item) => manifestOf(item).category === category);

        if (inCategory.length > 0) {
            groups.push({ title: DRIVER_CATEGORY_TITLES[category], items: inCategory });
        }
    }

    const other = byName.filter((item) => manifestOf(item).category === undefined);

    if (other.length > 0) {
        groups.push({ title: OTHER_DRIVERS_TITLE, items: other });
    }

    return groups;
}

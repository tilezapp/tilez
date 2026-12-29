// A place on Earth, as a data source or a connection names it: `lat` and `lon` in decimal degrees.

export interface Place {
    readonly lat: number;
    readonly lon: number;
}

/** What a tile whose source names no place says. */
export const NO_PLACE = 'has no place yet: fill in its latitude and longitude, in the tile\'s data source';

/** A number, or the number a text holds; undefined for anything else. */
export function numberOf(value: unknown) : number | undefined {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

    return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

/** The place the options name; undefined where they name none, or one that does not exist. */
export function placeOf(options: Readonly<Record<string, unknown>>) : Place | undefined {
    const lat = numberOf(options.lat);
    const lon = numberOf(options.lon);

    return lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? undefined : { lat, lon };
}

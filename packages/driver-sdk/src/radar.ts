// The radar of a place (docs/specs/radar-tile.md RD-2): what a source of the kind `radar` gives,
// for the radar tile. The frames are pictures of the rain only, on a transparent background, each
// centered on the place at the zoom given, so that a map at the same place and zoom lines up with them.

/** One frame of the radar: when it was made, and its picture. */
export interface RadarFrame {
    /** When the frame was made, in milliseconds since 1970 (UTC). */
    readonly time: number;
    /** The address of its picture: square, `size` pixels, centered on the place. */
    readonly image: string;
}

/**
 * The map under the rain (radar-tile.md RD-4): its pieces' address, `{z}`, `{x}` and `{y}` in it, at a
 * zoom such that the map's world is as wide as the rain's (`size` × 2^zoom pixels).
 */
export interface RadarMap {
    /** A piece's address, with `{z}`, `{x}` and `{y}`. */
    readonly url: string;
    /** A piece's side, in pixels: 256 or 512. */
    readonly size: number;
    /** Drawn darkened: a light map shown dark (OpenStreetMap's). */
    readonly darken: boolean;
    /** Who to credit for the map. */
    readonly credit: string;
}

export interface RadarFrames {
    readonly lat: number;
    readonly lon: number;
    /** The map's zoom the pictures are at (Web Mercator, as map tiles): at zoom z, one picture is the world's width over 2^z. */
    readonly zoom: number;
    /** The pictures' side, in pixels. */
    readonly size: number;
    /** Oldest first. */
    readonly frames: readonly RadarFrame[];
    /** Who to credit, shown with the radar. */
    readonly credit: string;
    /** The map to draw under the rain. */
    readonly map: RadarMap;
}

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown) : value is number => typeof value === 'number' && Number.isFinite(value);

/** Whether a reading's value is a radar (a source's `RadarFrames`). */
export function isRadarFrames(value: unknown) : value is RadarFrames {
    return isRecord(value)
        && isNumber(value.lat)
        && isNumber(value.lon)
        && isNumber(value.zoom)
        && isNumber(value.size)
        && typeof value.credit === 'string'
        && isRecord(value.map)
        && typeof value.map.url === 'string'
        && isNumber(value.map.size)
        && typeof value.map.credit === 'string'
        && Array.isArray(value.frames)
        && value.frames.every((frame) => isRecord(frame) && isNumber(frame.time) && typeof frame.image === 'string');
}

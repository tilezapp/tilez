import type { RadarFrames } from '@tilez/driver-sdk';
import type { TileOf } from '@tilez/model';

// The radar tile (docs/specs/radar-tile.md RD-3 to RD-6): what it draws, worked out apart from
// drawing it. The rain's pictures are squares centered on the place at a map zoom (Web Mercator,
// as map tiles are); the map under them is the one the source names (OpenStreetMap's, or CARTO's
// with a key), in its pieces at the zoom where its world is as wide as the rain's, placed so that
// the square around the place is covered.

export type RadarTile = TileOf<'radar'>;

/** A piece of the map: its address, and where it goes in the square (its top left and side, in the square's pixels). */
export interface MapPiece {
    readonly url: string;
    readonly left: number;
    readonly top: number;
    readonly size: number;
}

/** Where a place is on the map at zoom z, in pixels of a world `size` × 2^z wide (Web Mercator). */
export function worldPixel(lat: number, lon: number, zoom: number, size: number) : { x: number; y: number } {
    const world = size * 2 ** zoom;
    const latitude = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;

    return {
        x: ((lon + 180) / 360) * world,
        y: ((1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2) * world,
    };
}

/**
 * The map's pieces that cover the square of `radar.size` pixels around the place, as the rain's
 * pictures are. The map's zoom is the rain's where its pieces are as large; a zoom further in for
 * pieces half as large (OpenStreetMap's 256 under 512 of rain), so that both worlds are as wide.
 */
export function mapPieces(radar: Pick<RadarFrames, 'lat' | 'lon' | 'zoom' | 'size' | 'map'>) : MapPiece[] {
    const { size } = radar;
    const piece = radar.map.size;
    const zoom = radar.zoom + Math.round(Math.log2(size / piece));
    const center = worldPixel(radar.lat, radar.lon, radar.zoom, size);
    const left = center.x - size / 2;
    const top = center.y - size / 2;
    const count = 2 ** zoom;
    const pieces: MapPiece[] = [];

    for (let row = Math.floor(top / piece); row <= Math.floor((top + size - 1) / piece); row++) {
        if (row < 0 || row >= count) {
            continue;
        }

        for (let column = Math.floor(left / piece); column <= Math.floor((left + size - 1) / piece); column++) {
            // Across the date line, the map goes on round the world.
            const wrapped = ((column % count) + count) % count;
            const url = radar.map.url.replace('{z}', String(zoom)).replace('{x}', String(wrapped)).replace('{y}', String(row));
            pieces.push({ url, left: column * piece - left, top: row * piece - top, size: piece });
        }
    }

    return pieces;
}

/** How long a frame shows in a loop, in milliseconds (RD-3): the newest longer, so that the loop reads as ending there. */
export const FRAME_MS = 250;
export const NEWEST_MS = 5000;

/** How long frame `index` of `count` shows. */
export const frameMs = (index: number, count: number) : number => (index === count - 1 ? NEWEST_MS : FRAME_MS);

/** The frame shown: the loop's place while it runs, else the newest (RD-3; a display's page, displays.md DY-22). */
export const shownFrame = (index: number, newest: number, isLooping: boolean) : number => (isLooping ? Math.min(index, newest) : newest);

/** The frame's time as the tile shows it: hours and minutes, in the device's time zone. */
export function frameTime(time: number, locale: string | undefined) : string {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(time));
}

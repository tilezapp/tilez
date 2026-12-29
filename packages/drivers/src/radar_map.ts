import type { RadarMap } from '@tilez/driver-sdk';

/**
 * The map under the rain (radar-tile.md RD-4; the owner, 2026-11-10, after CARTO began to ask for a
 * key): OpenStreetMap's, darkened, which needs none; CARTO's dark map where the connection has a
 * CARTO key. Both credit OpenStreetMap; CARTO's also CARTO.
 */
export function radarMapOf(mapKey: string | undefined) : RadarMap {
    return mapKey
        ? { url: `https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}@2x.png?key=${encodeURIComponent(mapKey)}`, size: 512, darken: false, credit: '© OpenStreetMap contributors, © CARTO' }
        : { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', size: 256, darken: true, credit: '© OpenStreetMap contributors' };
}

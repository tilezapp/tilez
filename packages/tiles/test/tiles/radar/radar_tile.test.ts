import { describe, expect, it } from 'vitest';
import { FRAME_MS, NEWEST_MS, frameMs, mapPieces, shownFrame, worldPixel } from '../../../src/tiles/radar/radar_tile.ts';

// The radar tile's map (docs/specs/radar-tile.md RD-4, RD-6): the map's pieces placed under the rain's square.

const CARTO = { url: 'https://carto.test/{z}/{x}/{y}@2x.png', size: 512, darken: false, credit: 'CARTO' };
const OSM = { url: 'https://osm.test/{z}/{x}/{y}.png', size: 256, darken: true, credit: 'OSM' };

describe('the radar tile\'s map', () => {
    it('puts a place where Web Mercator does: 0,0 in the middle of the world', () => {
        expect(worldPixel(0, 0, 0, 512)).toEqual({ x: 256, y: 256 });
        expect(worldPixel(0, 180, 1, 512).x).toBe(1024);
        // North is up: a place further north is higher (a smaller y).
        expect(worldPixel(51, 4.35, 7, 512).y).toBeLessThan(worldPixel(50, 4.35, 7, 512).y);
    });

    it('covers the square around the place with whole pieces at the same zoom, each placed where it goes', () => {
        const pieces = mapPieces({ lat: 51.05, lon: 4.4, zoom: 7, size: 512, map: CARTO });

        expect(pieces.length).toBeGreaterThanOrEqual(1);
        expect(pieces.length).toBeLessThanOrEqual(4);
        expect(pieces.every((piece) => /^https:\/\/carto\.test\/7\/\d+\/\d+@2x\.png$/.test(piece.url))).toBe(true);
        // Together they reach from the square's top left to its bottom right.
        expect(Math.min(...pieces.map((piece) => piece.left))).toBeLessThanOrEqual(0);
        expect(Math.min(...pieces.map((piece) => piece.top))).toBeLessThanOrEqual(0);
        expect(Math.max(...pieces.map((piece) => piece.left + 512))).toBeGreaterThanOrEqual(512);
        expect(Math.max(...pieces.map((piece) => piece.top + 512))).toBeGreaterThanOrEqual(512);
    });

    it('goes on round the world across the date line', () => {
        const pieces = mapPieces({ lat: 0, lon: 179.9, zoom: 3, size: 512, map: CARTO });

        expect(pieces.map((piece) => piece.url)).toEqual(expect.arrayContaining([expect.stringContaining('/3/0/'), expect.stringContaining('/3/7/')]));
    });

    it('takes a map of 256-pixel pieces one zoom further in, so that it lines up with the rain', () => {
        const pieces = mapPieces({ lat: 51.05, lon: 4.4, zoom: 7, size: 512, map: OSM });

        expect(pieces.every((piece) => piece.size === 256 && /^https:\/\/osm\.test\/8\//.test(piece.url))).toBe(true);
        expect(pieces.length).toBeGreaterThanOrEqual(4);
        expect(pieces.length).toBeLessThanOrEqual(9);
        // The place in the middle of the square is on the piece the map's own numbering puts it on.
        const middle = pieces.find((each) => each.left <= 256 && each.left + 256 > 256 && each.top <= 256 && each.top + 256 > 256);
        const [, column, row] = /\/8\/(\d+)\/(\d+)\.png$/.exec(middle?.url ?? '') ?? [];
        const center = worldPixel(51.05, 4.4, 8, 256);
        expect(Math.floor(center.x / 256)).toBe(Number(column));
        expect(Math.floor(center.y / 256)).toBe(Number(row));
    });

    it('shows each frame half a second in a loop, the newest two', () => {
        expect(frameMs(0, 13)).toBe(FRAME_MS);
        expect(frameMs(12, 13)).toBe(NEWEST_MS);
    });

    it('shows the loop\'s frame while it runs, else the newest, as on a display\'s page (displays.md DY-22)', () => {
        expect(shownFrame(3, 12, true)).toBe(3);
        expect(shownFrame(20, 12, true)).toBe(12);
        expect(shownFrame(3, 12, false)).toBe(12);
    });
});

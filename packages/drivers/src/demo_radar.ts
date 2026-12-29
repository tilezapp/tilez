import type { RadarFrames } from '@tilez/driver-sdk';
import { LATITUDE, LONGITUDE } from './demo_world.ts';
import { radarMapOf } from './radar_map.ts';

// The demo home's weather radar (docs/specs/radar-tile.md RD-2): frames of the past two hours, as
// Tilez Cloud's are, but drawn: a few showers drifting across the square around the demo's place,
// each frame an SVG picture worked out from its time alone, so that it is the same on every device
// and needs no network for the rain. The map under it is OpenStreetMap's, darkened, as a radar connection's without a map key.

const MINUTE = 60_000;
const FRAMES = 13;
const STEP = 10 * MINUTE;
const SIZE = 512;
const ZOOM = 7;

/** A shower: where it is at time 0 (in the square's pixels), how it drifts (pixels a minute), its size and strength. */
interface Shower {
    readonly x: number;
    readonly y: number;
    readonly dx: number;
    readonly dy: number;
    readonly radius: number;
    readonly strength: number;
}

/** Showers coming in from the south-west, as most rain does there; they wrap round the square. */
const SHOWERS: readonly Shower[] = [
    { x: 40, y: 380, dx: 0.9, dy: -0.35, radius: 90, strength: 0.9 },
    { x: 300, y: 450, dx: 0.8, dy: -0.4, radius: 60, strength: 0.6 },
    { x: 180, y: 120, dx: 1.0, dy: -0.3, radius: 110, strength: 1 },
    { x: 420, y: 250, dx: 0.7, dy: -0.25, radius: 45, strength: 0.5 },
    { x: 520, y: 40, dx: 0.85, dy: -0.3, radius: 75, strength: 0.8 },
    { x: 260, y: 300, dx: 0.95, dy: -0.35, radius: 55, strength: 0.7 },
];

/** Light rain to heavy: the showers' rings, outside in. */
const RINGS = [
    { at: 1, color: '#88ddee', opacity: 0.55 },
    { at: 0.72, color: '#0099cc', opacity: 0.7 },
    { at: 0.48, color: '#005588', opacity: 0.8 },
    { at: 0.28, color: '#ffee00', opacity: 0.85 },
    { at: 0.14, color: '#ff8800', opacity: 0.9 },
] as const;

/** A shower leaving the square on one side comes back on the other, just out of sight, so that some are always in view. */
const SPAN = SIZE + 120;
const wrap = (value: number) : number => ((value % SPAN) + SPAN) % SPAN - 60;

/** One frame's picture: the showers where they are at `time`, as an SVG data address. */
function framePicture(time: number) : string {
    const minutes = time / MINUTE;
    const shapes = SHOWERS.flatMap((shower) => {
        const cx = wrap(shower.x + shower.dx * minutes);
        const cy = wrap(shower.y + shower.dy * minutes);
        // A shower swells and fades over a few hours.
        const swell = 0.75 + 0.25 * Math.sin(minutes / 47 + shower.x);

        return RINGS.filter((ring) => ring.at <= 1.05 * shower.strength * swell + 0.1).map((ring) => {
            const r = shower.radius * ring.at * swell;

            return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(r * 1.3).toFixed(1)}" ry="${r.toFixed(1)}" fill="${ring.color}" fill-opacity="${ring.opacity}"/>`;
        });
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}"><filter id="s"><feGaussianBlur stdDeviation="6"/></filter><g filter="url(#s)">${shapes.join('')}</g></svg>`;

    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The demo's radar at `time`: the last two hours, a frame every ten minutes, the newest at the last ten minutes' start. */
export function demoRadar(time: number) : RadarFrames {
    const newest = Math.floor(time / STEP) * STEP;
    const frames = Array.from({ length: FRAMES }, (_, index) => {
        const at = newest - (FRAMES - 1 - index) * STEP;

        return { time: at, image: framePicture(at) };
    });

    return { lat: LATITUDE, lon: LONGITUDE, zoom: ZOOM, size: SIZE, frames, credit: 'rain drawn by the demo', map: radarMapOf(undefined) };
}

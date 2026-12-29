import type { RgbFrame } from './png.ts';

// What changed between two frames of a display's page, as the regions to send (docs/specs/displays.md
// DY-24): a change inside a tile sends the whole tile; changes outside the tiles go as one box around
// them. Compared by blocks of 16 × 16 pixels.

export const BLOCK = 16;

export interface Region {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** The blocks of BLOCK × BLOCK pixels that differ, by their top left; every block when there is nothing before. */
export function changedBlocks(before: RgbFrame | undefined, after: RgbFrame) : [number, number][] {
    const { width, height } = after;
    const blocks: [number, number][] = [];

    for (let top = 0; top < height; top += BLOCK) {
        for (let left = 0; left < width; left += BLOCK) {
            let differs = before === undefined || before.width !== width || before.height !== height;
            const right = Math.min(width, left + BLOCK);

            for (let y = top; !differs && y < Math.min(height, top + BLOCK); y++) {
                const start = (y * width + left) * 3;
                const end = (y * width + right) * 3;

                for (let at = start; !differs && at < end; at++) {
                    differs = before!.rgb[at] !== after.rgb[at];
                }
            }

            if (differs) {
                blocks.push([left, top]);
            }
        }
    }

    return blocks;
}

/** The regions that bring the screen up to date: each tile with a changed block, whole, cut at the screen; the other blocks as one box. */
export function regionsOf(blocks: readonly [number, number][], tiles: readonly Region[], screen: { width: number; height: number }) : Region[] {
    const touched: Region[] = [];
    const outside: [number, number][] = [];

    for (const [x, y] of blocks) {
        const tile = tiles.find((each) => x + BLOCK > each.x && x < each.x + each.width && y + BLOCK > each.y && y < each.y + each.height);

        if (!tile) {
            outside.push([x, y]);
        } else if (!touched.includes(tile)) {
            touched.push(tile);
        }
    }

    const regions = touched.map((tile) => cut(tile, screen)).filter((region) => region.width > 0 && region.height > 0);

    if (outside.length > 0) {
        const left = Math.min(...outside.map(([x]) => x));
        const top = Math.min(...outside.map(([, y]) => y));
        const right = Math.max(...outside.map(([x]) => x + BLOCK));
        const bottom = Math.max(...outside.map(([, y]) => y + BLOCK));

        regions.push(cut({ x: left, y: top, width: right - left, height: bottom - top }, screen));
    }

    return regions;
}

/** A region of the frame's pixels. */
export function crop(frame: RgbFrame, region: Region) : RgbFrame {
    const rgb = new Uint8Array(region.width * region.height * 3);

    for (let row = 0; row < region.height; row++) {
        const from = ((region.y + row) * frame.width + region.x) * 3;

        rgb.set(frame.rgb.subarray(from, from + region.width * 3), row * region.width * 3);
    }

    return { width: region.width, height: region.height, rgb };
}

function cut(region: Region, screen: { width: number; height: number }) : Region {
    const x = Math.max(0, Math.round(region.x));
    const y = Math.max(0, Math.round(region.y));

    return { x, y, width: Math.min(screen.width, Math.round(region.x + region.width)) - x, height: Math.min(screen.height, Math.round(region.y + region.height)) - y };
}

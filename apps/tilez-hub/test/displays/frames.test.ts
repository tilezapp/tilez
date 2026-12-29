import { describe, expect, it } from 'vitest';
import { BLOCK, changedBlocks, crop, regionsOf } from '../../src/displays/frames.ts';

// What changed between two frames of a display's page, as the regions to send (docs/specs/displays.md DY-24).

const SCREEN = { width: 64, height: 48 };

function frameOf(paint?: (x: number, y: number) => number) : { width: number; height: number; rgb: Uint8Array } {
    const rgb = new Uint8Array(SCREEN.width * SCREEN.height * 3);

    for (let y = 0; y < SCREEN.height; y++) {
        for (let x = 0; x < SCREEN.width; x++) {
            rgb.fill(paint?.(x, y) ?? 0, (y * SCREEN.width + x) * 3, (y * SCREEN.width + x) * 3 + 3);
        }
    }

    return { ...SCREEN, rgb };
}

describe('the changes of a display\'s page', () => {
    it('finds every block with nothing before, and only the blocks that changed after', () => {
        const before = frameOf();
        const after = frameOf((x, y) => (x === 20 && y === 5 ? 9 : 0));

        expect(changedBlocks(undefined, before)).toHaveLength((SCREEN.width / BLOCK) * (SCREEN.height / BLOCK));
        expect(changedBlocks(before, after)).toEqual([[16, 0]]);
        expect(changedBlocks(before, before)).toEqual([]);
    });

    it('sends a tile whole, cut at the screen, and the changes outside the tiles as one box', () => {
        const tile = { x: 10, y: 4, width: 30, height: 60 };

        expect(regionsOf([[16, 0], [32, 16]], [tile], SCREEN)).toEqual([{ x: 10, y: 4, width: 30, height: 44 }]);
        expect(regionsOf([[48, 0], [48, 32]], [tile], SCREEN)).toEqual([{ x: 48, y: 0, width: 16, height: 48 }]);
    });

    it('takes a region\'s pixels', () => {
        const frame = frameOf((x, y) => x + y);
        const part = crop(frame, { x: 2, y: 3, width: 2, height: 1 });

        expect([...part.rgb]).toEqual([5, 5, 5, 6, 6, 6]);
    });
});

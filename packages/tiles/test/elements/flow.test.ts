import { describe, expect, it } from 'vitest';
import { drawFlow, type FlowState } from '../../src/elements/flow.ts';

describe('flow (legacy FlowView)', () => {
    /** Just enough of a 2D context: records rectangles and path points at a pixel ratio of 2. */
    function recordingContext() {
        const filled: string[] = [];
        const moves: number[] = [];
        const ctx = {
            getTransform: () => ({ a: 2 }),
            fillRect: () => filled.push('rect'),
            save() {},
            restore() {},
            beginPath() {},
            rect() {},
            clip() {},
            translate() {},
            moveTo: (x: number) => moves.push(x),
            lineTo() {},
            closePath() {},
            fill: () => filled.push('path'),
            fillStyle: '',
        };

        return { ctx: ctx as unknown as CanvasRenderingContext2D, filled, moves };
    }

    const box = { left: 0, top: 0, width: 100, height: 10 };
    const flow = { speed: 4, direction: 1, orientation: 1, color: '#fff' };

    it('stays in place when painted again at the same time, as on a display\'s page (displays.md DY-22)', () => {
        const { ctx } = recordingContext();
        const state: FlowState = { offset: 0 };

        drawFlow(ctx, box, flow, state, 0);
        drawFlow(ctx, box, flow, state, 0);

        expect(state.offset).toBe(0);
    });

    it('draws a gray bar when nothing flows', () => {
        const { ctx, filled } = recordingContext();
        drawFlow(ctx, box, { ...flow, direction: 0 }, { offset: 0 }, 0);

        expect(filled).toEqual(['rect']);
    });

    it('moves by speed device pixels per 100 ms and wraps after one chevron', () => {
        const { ctx } = recordingContext();
        const state: FlowState = { offset: 0 };
        drawFlow(ctx, box, flow, state, 1000);
        expect(state.offset).toBe(0);

        // 100 ms at speed 4 is 4 device pixels, 2 CSS pixels at a ratio of 2.
        drawFlow(ctx, box, flow, state, 1100);
        expect(state.offset).toBeCloseTo(2);

        // A chevron is 10 CSS pixels long here (the band's height): 2 + 9 wraps to 1.
        drawFlow(ctx, box, flow, state, 1550);
        expect(state.offset).toBeCloseTo(1);
    });
});

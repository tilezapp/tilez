import { describe, expect, it } from 'vitest';
import { easeOut, isTweening, retarget, stillTween, tweenAt } from '../src/tween.ts';

describe('tween', () => {
    it('eases out from 0 to 1', () => {
        expect(easeOut(0)).toBe(0);
        expect(easeOut(1)).toBe(1);
        expect(easeOut(0.5)).toBeCloseTo(0.875);
    });

    it('moves from where the numbers were to the new ones over its duration, and stops there', () => {
        const tween = retarget(stillTween([10, 20]), [20, 0], 1000, 500);

        expect(tweenAt(tween, 1000)).toEqual([10, 20]);
        expect(tweenAt(tween, 1250)).toEqual([18.75, 2.5]);
        expect(tweenAt(tween, 1500)).toEqual([20, 0]);
        expect(tweenAt(tween, 9999)).toEqual([20, 0]);
        expect(tweenAt(tween, 900)).toEqual([10, 20]);
        expect(isTweening(tween, 1250)).toBe(true);
        expect(isTweening(tween, 1500)).toBe(false);
    });

    it('carries on from where it is when a new value comes in during a move', () => {
        const first = retarget(stillTween([0]), [100], 0, 500);
        const second = retarget(first, [0], 250, 500);

        expect(second.from).toEqual([87.5]);
        expect(tweenAt(second, 250)).toEqual([87.5]);
    });

    it('keeps the tween for the same numbers, so that drawing again does not restart it', () => {
        const tween = retarget(stillTween([1]), [2], 0, 500);

        expect(retarget(tween, [2], 100, 500)).toBe(tween);
    });

    it('shows a missing number, a number appearing and a number added at once', () => {
        const tween = retarget(stillTween([null, 5]), [10, null, 7], 0, 500);

        expect(tweenAt(tween, 100)).toEqual([10, null, 7]);
        // Nothing moves, so nothing needs drawing on every frame.
        expect(isTweening(tween, 100)).toBe(false);
    });

    it('jumps with no duration', () => {
        const tween = retarget(stillTween([0]), [100], 0, 0);

        expect(tweenAt(tween, 0)).toEqual([100]);
        expect(isTweening(tween, 0)).toBe(false);
    });
});

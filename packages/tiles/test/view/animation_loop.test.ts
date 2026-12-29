import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The engine's frame callbacks, run by hand.
let pending: ((now: number) => void)[] = [];
let clock = 0;

function runFrame() : void {
    clock += 16;
    const due = pending;
    pending = [];
    for (const callback of due) {
        callback(clock);
    }
}

describe('animation loop', () => {
    beforeEach(() => {
        pending = [];
        vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
            pending.push(callback);

            return pending.length;
        });
        vi.resetModules();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('asks the engine for frames only while something animates', async () => {
        const { onAnimationFrame } = await import('../../src/view/animation_loop.ts');
        const first = vi.fn();
        const second = vi.fn();

        const stopFirst = onAnimationFrame(first);
        const stopSecond = onAnimationFrame(second);
        // One loop for both: one request per frame.
        expect(pending).toHaveLength(1);
        runFrame();
        runFrame();
        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(2);
        expect(pending).toHaveLength(1);

        stopFirst();
        runFrame();
        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(3);

        stopSecond();
        runFrame();
        // Nothing animates: no further frame is asked for.
        expect(pending).toHaveLength(0);
    });

    it('keeps running when one callback throws', async () => {
        const { onAnimationFrame } = await import('../../src/view/animation_loop.ts');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const healthy = vi.fn();
        onAnimationFrame(() => {
            throw new Error('broken tile');
        });
        onAnimationFrame(healthy);

        runFrame();
        runFrame();
        expect(healthy).toHaveBeenCalledTimes(2);
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Motion on the dashboard (docs/specs/displays.md DY-22): the system's wish for reduced motion, and a
// display's page, kept still. The module keeps its state for the page's life: each test loads it anew.

describe('motion', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('follows the system\'s wish for reduced motion', async () => {
        let isReduced = false;
        vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' && isReduced }));
        const motion = await import('../../src/view/motion.ts');

        expect(motion.prefersReducedMotion()).toBe(false);

        isReduced = true;

        expect(motion.prefersReducedMotion()).toBe(true);
        expect(motion.isKeptStill()).toBe(false);
    });

    it('stops all motion on a display\'s page, whatever the system asks', async () => {
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        const motion = await import('../../src/view/motion.ts');

        motion.keepStill();

        expect(motion.isKeptStill()).toBe(true);
        expect(motion.prefersReducedMotion()).toBe(true);
    });

    it('moves where there is no matchMedia, as in Node', async () => {
        const motion = await import('../../src/view/motion.ts');

        expect(motion.prefersReducedMotion()).toBe(false);
    });
});

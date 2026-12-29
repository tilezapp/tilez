import { describe, expect, it } from 'vitest';
import { EARLY_END_MS, EARLY_ENDS_TO_GIVE_UP, afterEnd } from '../../src/updates/early_end.ts';

// When the hub's launcher gives up a downloaded release that ends early (hub-updates.md HU-8): a
// release on trial at once; a kept one only at its third early end in a row, so that one bad start
// after a restart does not give up a release that works.

const EARLY = EARLY_END_MS - 1;

describe('a server that ends by itself', () => {
    it('gives up a release on trial that ends in its first minute', () => {
        expect(afterEnd({ build: 7, isTrial: true, ranMs: EARLY }, undefined)).toEqual({ giveUp: 'it ended in its first minute', earlyEnds: undefined });
    });

    it('does not give up a kept release that ends early once, but counts it', () => {
        expect(afterEnd({ build: 7, isTrial: false, ranMs: EARLY }, undefined)).toEqual({ giveUp: undefined, earlyEnds: { build: 7, count: 1 } });
    });

    it('gives up a kept release at its third early end in a row', () => {
        const second = afterEnd({ build: 7, isTrial: false, ranMs: EARLY }, { build: 7, count: 1 });

        expect(second).toEqual({ giveUp: undefined, earlyEnds: { build: 7, count: 2 } });

        const third = afterEnd({ build: 7, isTrial: false, ranMs: EARLY }, second.earlyEnds);

        expect(EARLY_ENDS_TO_GIVE_UP).toBe(3);
        expect(third).toEqual({ giveUp: 'it ended in its first minute 3 times in a row', earlyEnds: undefined });
    });

    it('counts again from one for another release', () => {
        expect(afterEnd({ build: 8, isTrial: false, ranMs: EARLY }, { build: 7, count: 2 })).toEqual({ giveUp: undefined, earlyEnds: { build: 8, count: 1 } });
    });

    it('ends the count when the server ran a minute or more', () => {
        expect(afterEnd({ build: 7, isTrial: false, ranMs: EARLY_END_MS }, { build: 7, count: 2 })).toEqual({ giveUp: undefined, earlyEnds: undefined });
        expect(afterEnd({ build: 7, isTrial: true, ranMs: EARLY_END_MS + 5_000 }, undefined)).toEqual({ giveUp: undefined, earlyEnds: undefined });
    });

    it('never gives up the image\'s own server, which has nothing to go back to', () => {
        expect(afterEnd({ build: undefined, isTrial: false, ranMs: 10 }, { build: 7, count: 2 })).toEqual({ giveUp: undefined, earlyEnds: undefined });
    });
});

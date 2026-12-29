import { describe, expect, it } from 'vitest';
import { concernsOf, stateText } from '../../src/admin/overview_state.ts';

// The hub's overview's line of state (hub-usability.md HB-11).

const READY = { ready: { build: 2, version: '1.0.7', notes: { hub: [], app: [] } } };

describe('the hub\'s line of state', () => {
    it('is all is well when nothing needs a look', () => {
        expect(stateText(concernsOf(true, {}, 0))).toBe('All is well.');
        expect(stateText(concernsOf(undefined, undefined, 0))).toBe('All is well.');
    });

    it('says what needs a look, as one sentence', () => {
        expect(stateText(concernsOf(true, READY, 0))).toBe('An update is ready.');
        expect(stateText(concernsOf(false, undefined, 1))).toBe('No admin password yet and 1 value fails to log.');
        expect(stateText(concernsOf(false, READY, 2))).toBe('An update is ready, no admin password yet and 2 values fail to log.');
    });
});

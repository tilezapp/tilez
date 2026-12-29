import { describe, expect, it } from 'vitest';
import type { AppUpdateStatus } from '@tilez/bridge';
import { isQuietMoment, QUIET_MS, updatedNotice } from '../../src/updates/app_updates.ts';

// When a downloaded release may take over, and the notice after it did (app-updates AU-25, QAU-1).

const status = (source: 'built-in' | 'downloaded', version: string) : AppUpdateStatus => ({ enabled: true, active: { build: 3, version, source }, channel: 'stable' });

describe('app updates on the page', () => {
    it('take over only after ten minutes untouched, not editing and nothing open', () => {
        const now = 1_000_000_000;
        const idle = { lastActivity: now - QUIET_MS, editing: false, somethingOpen: false };

        expect(isQuietMoment(now, idle)).toBe(true);
        expect(isQuietMoment(now, { ...idle, lastActivity: now - QUIET_MS + 1 })).toBe(false);
        expect(isQuietMoment(now, { ...idle, editing: true })).toBe(false);
        expect(isQuietMoment(now, { ...idle, somethingOpen: true })).toBe(false);
    });

    it('say once that the app was updated, after a downloaded release took over', () => {
        expect(updatedNotice(status('downloaded', '0.27.1'), '0.27.0')).toBe('Updated to 0.27.1.');
        expect(updatedNotice(status('downloaded', '0.27.1'), '0.27.1')).toBeUndefined();
        // The built-in bundle after a store update, and a first start, say nothing.
        expect(updatedNotice(status('built-in', '0.28.0'), '0.27.1')).toBeUndefined();
        expect(updatedNotice(status('downloaded', '0.27.1'), undefined)).toBeUndefined();
    });
});

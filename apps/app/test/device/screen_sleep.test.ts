import { describe, expect, it } from 'vitest';
import { parseAppSettings, type AppSettings } from '../../src/data/app_settings.ts';
import { actingSettings, brightnessFor, isSleepTime, screenState, WAKE_MS } from '../../src/device/screen_sleep.ts';

// The screen asleep, dimmed or awake (docs/specs/settings.md AP-3, AP-5, AP-7).

const at = (time: string) : Date => new Date(`2026-10-28T${time}:00`);
const settings = (overrides: Partial<AppSettings> = {}) : AppSettings => ({ ...parseAppSettings({}), ...overrides });
const night = settings({ sleep: { enabled: true, from: '23:00', to: '06:30' } });

describe('app settings: the file', () => {
    it('reads an older file with keep awake only, the rest off', () => {
        expect(parseAppSettings({ keepAwake: false })).toEqual({
            keepAwake: false,
            sleep: { enabled: false, from: '23:00', to: '06:30' },
            dim: { enabled: false, minutes: 5 },
            wakeOnApproach: false,
            showsDiagnostics: false,
            advancedEditing: false,
        });
    });

    it('takes the defaults for what is wrong: a time that is not one, minutes that cannot be chosen', () => {
        const parsed = parseAppSettings({ sleep: { enabled: true, from: '25:00', to: '7:00' }, dim: { enabled: true, minutes: 7 }, wakeOnApproach: 'yes' });

        expect(parsed.sleep).toEqual({ enabled: true, from: '23:00', to: '06:30' });
        expect(parsed.dim).toEqual({ enabled: true, minutes: 5 });
        expect(parsed.wakeOnApproach).toBe(false);
    });
});

describe('screen sleep: the sleep times', () => {
    it('cross midnight when the end comes before the start', () => {
        expect(isSleepTime(at('22:59'), night.sleep)).toBe(false);
        expect(isSleepTime(at('23:00'), night.sleep)).toBe(true);
        expect(isSleepTime(at('03:00'), night.sleep)).toBe(true);
        expect(isSleepTime(at('06:29'), night.sleep)).toBe(true);
        expect(isSleepTime(at('06:30'), night.sleep)).toBe(false);
    });

    it('lie within a day otherwise, and are never when switched off', () => {
        const afternoon = { enabled: true, from: '13:00', to: '14:00' };
        expect(isSleepTime(at('12:59'), afternoon)).toBe(false);
        expect(isSleepTime(at('13:30'), afternoon)).toBe(true);
        expect(isSleepTime(at('14:00'), afternoon)).toBe(false);
        expect(isSleepTime(at('03:00'), { ...night.sleep, enabled: false })).toBe(false);
    });
});

describe('screen sleep: the state', () => {
    it('blanks during the sleep times, and a touch wakes it for a minute', () => {
        const now = at('02:00');
        expect(screenState(now, night, now.getTime() - 3_600_000)).toBe('blanked');
        expect(screenState(now, night, now.getTime() - WAKE_MS + 1)).toBe('awake');
        expect(screenState(now, night, now.getTime() - WAKE_MS)).toBe('blanked');
    });

    it('dims after the minutes without a touch, outside the sleep times', () => {
        const dims = settings({ ...night, dim: { enabled: true, minutes: 5 } });
        const noon = at('12:00');
        expect(screenState(noon, dims, noon.getTime() - 4 * 60_000)).toBe('awake');
        expect(screenState(noon, dims, noon.getTime() - 5 * 60_000)).toBe('dimmed');
        // At night it is blanked, not dimmed.
        const late = at('23:30');
        expect(screenState(late, dims, late.getTime() - 10 * 60_000)).toBe('blanked');
    });

    it('stays awake without keep awake: the system turns the screen off itself (AP-7)', () => {
        const now = at('02:00');
        expect(screenState(now, { ...night, keepAwake: false, dim: { enabled: true, minutes: 1 } }, 0)).toBe('awake');
    });

    it('gives the brightness: lowest blanked, low dimmed, the system\'s awake', () => {
        expect(brightnessFor('blanked')).toBe(0);
        expect(brightnessFor('dimmed')).toBe(0.1);
        expect(brightnessFor('awake')).toBeNull();
    });
});

describe('actingSettings', () => {
    const all = settings({ sleep: { enabled: true, from: '23:00', to: '06:30' }, dim: { enabled: true, minutes: 1 }, wakeOnApproach: true });

    it('leaves the settings as they are on a tablet or a computer', () => {
        expect(actingSettings(all, false)).toBe(all);
    });

    it('has no sleep times, dimming or waking on a phone, and keeps the rest (AP-9)', () => {
        const acting = actingSettings(all, true);

        expect(acting).toEqual({ ...all, sleep: { ...all.sleep, enabled: false }, dim: { ...all.dim, enabled: false }, wakeOnApproach: false });
        expect(screenState(at('02:00'), all, 0)).toBe('blanked');
        expect(screenState(at('02:00'), acting, 0)).toBe('awake');
    });
});

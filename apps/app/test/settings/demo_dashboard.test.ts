import { describe, expect, it } from 'vitest';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { DemoDriver } from '@tilez/drivers';
import { parseDashboard, tilesOf, type Dashboard } from '@tilez/model';
import { DEMO_DASHBOARDS, demoName, type DemoVersion } from '../../src/settings/demo_dashboard.ts';

function parsed(version: DemoVersion) : Dashboard {
    const result = parseDashboard(DEMO_DASHBOARDS[version]);
    if (!result.ok) {
        throw new Error(`${version}: ${result.issues.join('; ')}`);
    }

    return result.dashboard;
}

describe('the demo dashboards (demo-dashboard spec, issue #33)', () => {
    it.each(['tablet', 'phone'] as const)('%s: parses, on the demo connection alone (DD-1)', (version) => {
        const dashboard = parsed(version);

        expect(Object.keys(dashboard.connections)).toEqual(['demo']);
        expect(dashboard.connections.demo).toEqual({ driver: 'demo', config: {} });
    });

    // Both are laid out by hand (the tablet's since 2026-10-30, the phone's since 2026-11-05), and
    // checked for DD-1 and DD-10 only: not for every tile type, nor for given screens (DD-2, DD-3).
    it.each(['tablet', 'phone'] as const)('%s: names only devices and values the demo driver has, a history only of a number, and screens it has (DD-10)', async (version) => {
        const dashboard = parsed(version);
        const driver = new DemoDriver();
        await driver.init({}, createTestHost({ instantSleep: true }).host);
        const devices = new Set((await driver.choices('device', {})).map((choice) => choice.value));
        const problems: string[] = [];

        for (const screen of dashboard.screens) {
            for (const tile of tilesOf(screen)) {
                for (const [name, source] of Object.entries(tile.dataSources)) {
                    const where = `${screen.name} · ${tile.label ?? tile.type} · ${name}`;
                    const { device, value, history } = source.params as { device?: string; value?: string; history?: string };
                    if (source.connection !== 'demo' || device === undefined || !devices.has(device)) {
                        problems.push(`${where}: no device "${String(device)}"`);
                        continue;
                    }
                    if (value === undefined) {
                        continue;
                    }
                    const gives = (await driver.choices('value', { device })).find((choice) => choice.value === value)?.gives;
                    if (!gives) {
                        problems.push(`${where}: "${device}" has no value "${value}"`);
                    } else if (history !== undefined && gives.kind !== 'number') {
                        problems.push(`${where}: a history of a ${gives.kind}`);
                    }
                }
                const tap = tile.tap;
                if (tap?.kind === 'screen' && !dashboard.screens.some((each) => each.name === tap.screen && each !== screen)) {
                    problems.push(`${screen.name} · ${tile.label ?? tile.type}: a tap to "${tap.screen}"`);
                }
            }
        }

        expect(problems).toEqual([]);
    });

    it('is called "Demo", or the first "Demo <n>" the store does not have (DD-8)', () => {
        expect(demoName([])).toBe('Demo');
        expect(demoName(['Main', 'Demo'])).toBe('Demo 2');
        expect(demoName(['Demo', 'Demo 2', 'Demo 4'])).toBe('Demo 3');
    });
});

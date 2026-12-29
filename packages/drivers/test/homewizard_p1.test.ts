import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeWizardP1Driver } from '../src/homewizard_p1.ts';
import { fakeHost, source } from './support/fake_host.ts';

describe('HomeWizard P1 driver', () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => vi.useRealTimers());

    it('reports power and water readings to every source, whichever is due', async () => {
        const fake = fakeHost('homewizardp1', { host: '10.0.0.2' }, {
            'http://10.0.0.2/api/v1/data': {
                body: JSON.stringify({ active_power_w: 50, total_power_import_kwh: 5583.9, active_current_a: 4.1, active_voltage_l1_v: 233.4 }),
            },
        });
        const driver = new HomeWizardP1Driver();
        await driver.init({ host: '10.0.0.2' }, fake.host);
        const voltage = source('v', { attribute: 'active_voltage_l1_v' });
        const power = source('p', { tag: 'device', tagValue: 'power', attribute: 'power' });
        driver.register(voltage);
        driver.register(power);

        await driver.refresh([voltage]);
        expect(fake.calls).toHaveLength(1);
        expect(fake.notified).toEqual(['v', 'p']);
        // No tag: both readings, power last, which is the one the legacy value tile showed.
        expect((await driver.read(voltage))?.at(-1)?.value).toBe(233.4);
        expect((await driver.read(power))?.[0]?.value).toBe(50);

        // No throttling of its own: the scheduler decides when a refresh is due.
        await driver.refresh([power]);
        expect(fake.calls).toHaveLength(2);
    });

    it('fails the due sources with the reason instead of throwing', async () => {
        const fake = fakeHost('homewizardp1', { host: '10.0.0.2' }, { 'http://10.0.0.2/': { status: 503, body: '' } });
        const driver = new HomeWizardP1Driver();
        await driver.init({ host: '10.0.0.2' }, fake.host);
        const voltage = source('v', { attribute: 'active_voltage_l1_v' });
        driver.register(voltage);
        driver.register(source('p'));
        await driver.refresh([voltage]);
        expect(fake.failed).toEqual(['v: /api/v1/data answered 503']);
        expect(fake.notified).toEqual([]);
    });
});

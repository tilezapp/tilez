import { describe, expect, it } from 'vitest';
import { AirGradientDriver, tvocRawToPpb } from '../src/airgradient.ts';
import { fakeHost, source } from './support/fake_host.ts';

// The AirGradient driver (airgradient-driver.md): each poll's values as they are.

const URL = 'http://10.0.0.4/measures/current';

describe('AirGradient driver', () => {
    it('gives the sensor\'s values under plain names, and TVOC in ppb', async () => {
        const fake = fakeHost('airgradient', { host: '10.0.0.4' }, {
            [URL]: {
                body: JSON.stringify({ rco2: 700, pm01: 1, pm02Compensated: 1.5, pm02: 2, pm10: 2, tvocIndex: 350, tvocRaw: 32716, noxIndex: 1, atmpCompensated: 21.4, atmp: 22, rhumCompensated: 48, rhum: 45, serialno: 'abc' }),
            },
        });
        const driver = new AirGradientDriver();
        await driver.init({ host: '10.0.0.4' }, fake.host);
        const air = source('air');
        driver.register(air);

        await driver.refresh([air]);

        const value = (await driver.read(air))?.[0]?.value as Record<string, unknown>;
        expect(value).toMatchObject({ co2: 700, pm1: 1, pm25: 1.5, pm10: 2, tvoc: 350, nox: 1, temperature: 21.4, humidity: 48, rco2: 700, serialno: 'abc' });
        expect(value.tvoc_ppb).toBeCloseTo(tvocRawToPpb(32716));
        expect(Object.keys(value).some((key) => key.endsWith('_trend'))).toBe(false);
        expect(fake.notified).toEqual(['air']);
    });

    it('reads the uncompensated value where the sensor gives no compensated one', async () => {
        const fake = fakeHost('airgradient', { host: '10.0.0.4' }, { [URL]: { body: JSON.stringify({ pm02: 4, atmp: 22, rhum: 45 }) } });
        const driver = new AirGradientDriver();
        await driver.init({ host: '10.0.0.4' }, fake.host);
        const air = source('air', { attribute: 'pm25' });
        driver.register(air);

        await driver.refresh([air]);

        expect((await driver.read(source('air')))?.[0]?.value).toMatchObject({ pm25: 4, temperature: 22, humidity: 45, tvoc_ppb: undefined });
    });

    it('fails the due sources where the sensor does not answer', async () => {
        const fake = fakeHost('airgradient', { host: '10.0.0.4' }, { [URL]: { status: 503, body: '' } });
        const driver = new AirGradientDriver();
        await driver.init({ host: '10.0.0.4' }, fake.host);
        const air = source('air');
        driver.register(air);

        await driver.refresh([air]);

        expect(fake.failed).toEqual(['air: /measures/current answered 503']);
    });
});

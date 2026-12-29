import { describe, expect, it } from 'vitest';
import { manifestSecretKeys, parseManifest } from '@tilez/driver-sdk';
import { driverSecretKeys } from '../src/config.ts';
import { HomeWizardP1Driver } from '../src/homewizard_p1.ts';
import { BUILT_IN_MANIFESTS, RETIRED_DRIVERS } from '../src/manifests.ts';
import { fakeHost, source } from './support/fake_host.ts';

describe('built-in manifests', () => {
    it('are valid manifests whose secret fields are the config schemas\' credentials', () => {
        for (const [name, manifest] of Object.entries(BUILT_IN_MANIFESTS)) {
            expect(parseManifest(manifest)).toEqual({ ok: true, manifest });
            // But for the service key that Tilez connections from before still hold (public-services SV-2).
            expect(manifestSecretKeys(manifest)).toEqual(driverSecretKeys(name).filter((key) => key !== 'serviceKey'));
        }
        expect(driverSecretKeys('influx')).toEqual(['token']);
        expect(driverSecretKeys('evcc')).toEqual(['password']);
    });

    it('hold none of the drivers there used to be, each of which has a notice', () => {
        for (const [name, notice] of Object.entries(RETIRED_DRIVERS)) {
            expect(BUILT_IN_MANIFESTS).not.toHaveProperty(name);
            expect(notice).toMatch(/is no longer supported/);
        }
        expect(RETIRED_DRIVERS.ebusd).toMatch(/add an MQTT connection/);
        expect(RETIRED_DRIVERS).toHaveProperty('myvaillant');
    });

    it('let a driver reach only the host its configuration names', async () => {
        const fake = fakeHost('homewizardp1', { host: '10.0.0.2' }, { 'http://': { body: '{}' } });
        const driver = new HomeWizardP1Driver();
        // Configured with a different host than the gate was given: the request is refused.
        await driver.init({ host: '10.0.0.9' }, fake.host);
        const power = source('p');
        driver.register(power);
        await driver.refresh([power]);

        expect(fake.calls).toEqual([]);
        expect(fake.failed).toEqual([expect.stringMatching(/^p: not permitted: 10\.0\.0\.9 is not among the hosts/)]);
        expect(fake.denied).toHaveLength(1);
    });
});

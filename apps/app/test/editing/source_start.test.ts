import { describe, expect, it } from 'vitest';
import { readForm } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { withConnectionSettings } from '../../src/editing/source_start.ts';

// A connection's settings from before they were each data source's (public-services.md SV-23).

const weather = readForm(BUILT_IN_MANIFESTS['casa-weather'].sourceSchema);

describe('a data source\'s start', () => {
    it('is its connection\'s place, where the connection still has one', () => {
        const config = { lat: 50.85, lon: 4.35, units: 'metric' };

        expect(withConnectionSettings(weather, {}, config)).toEqual({ lat: 50.85, lon: 4.35 });
        expect(withConnectionSettings(weather, { read: 'forecast' }, config)).toEqual({ read: 'forecast', lat: 50.85, lon: 4.35 });
    });

    it('is left as it is with a place of its own, or a connection without one', () => {
        const own = { lat: 48.85, lon: 2.35, read: 'forecast' };

        expect(withConnectionSettings(weather, own, { lat: 50.85, lon: 4.35 })).toBe(own);
        expect(withConnectionSettings(weather, own, {})).toBe(own);
    });
});

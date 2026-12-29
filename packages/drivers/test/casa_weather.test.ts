import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldState, readForm, type DataSource } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { TILEZ_CLOUD_URL } from '../src/casa_services.ts';
import { CasaWeatherDriver } from '../src/casa_weather.ts';
import { checkDriverConfig, driverSecretKeys, DRIVER_SOURCE_SCHEMAS } from '../src/config.ts';
import { BUILT_IN_MANIFESTS, RETIRED_DRIVERS } from '../src/manifests.ts';

// "Tilez weather" (public-services.md SV-15, SV-16, SV-20, SV-23), against a stand-in for the public
// server's weather service.

// Always Tilez Cloud (issue #45); the requests go to the test host's stand-in, not there.
const SERVER = TILEZ_CLOUD_URL;
const NOW = Date.parse('2026-10-29T10:00:00+01:00');
const CONFIG = { lang: 'nl' };
const PLACE = { lat: 50.8712, lon: 4.3388 };
const FORECAST = { version: 1, location: { lat: 50.85, lon: 4.35, timeZone: 'Europe/Brussels' }, units: { temperature: '°C', wind: 'km/h', rain: 'mm' }, updated: NOW, hourly: [], periods: [], daily: [] };
const CURRENT = { temperature: 11.6, description: 'lichte regen', wind: 22 };
const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...PLACE, ...options });

const latitudeIn = (url: string) : string | undefined => /[?&]lat=([^&]*)/.exec(url)?.[1];

async function started(respond: (url: string) => RecordedResponse = () => ({ body: JSON.stringify({ location: { lat: 50.85, lon: 4.35 }, current: CURRENT, forecast: FORECAST }) }), config: Record<string, unknown> = CONFIG) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS['casa-weather'], config, http: (url) => respond(url) });
    const driver = new CasaWeatherDriver();
    await driver.init(config, test.host);

    return { driver, test };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('Tilez weather', () => {
    it('asks the server for the place and gives the current conditions and the forecast', async () => {
        const { driver, test } = await started();
        const temperature = source('t', { read: 'current', value: 'temperature' });
        const all = source('all', { read: 'current' });
        const forecast = source('f', { read: 'forecast' });
        await driver.refresh([temperature, all, forecast]);

        expect(test.requests.map((request) => request.url)).toEqual([`${SERVER}/api/services/weather?lat=50.8712&lon=4.3388&units=metric&lang=nl`]);
        expect(test.notified).toEqual(['t', 'all', 'f']);
        expect(await driver.read(temperature)).toEqual([{ value: 11.6 }]);
        expect(await driver.read(all)).toEqual([{ value: CURRENT }]);
        expect(await driver.read(forecast)).toEqual([{ value: FORECAST }]);
        expect(Object.keys(DRIVER_SOURCE_SCHEMAS['casa-weather'].shape)).toEqual(['lat', 'lon', 'read', 'value']);
    });

    it('gives each tile the weather of its own place, asking once for those of the same', async () => {
        const { driver, test } = await started((url) => {
            const lat = Number(latitudeIn(url));

            return lat === 60 ? { status: 502, body: '{"error":"The weather cannot be had now."}' } : { body: JSON.stringify({ location: {}, current: { ...CURRENT, temperature: lat }, forecast: FORECAST }) };
        });
        const warm = (id: string, lat: unknown) : DataSource => source(id, { lat, lon: 4, read: 'current', value: 'temperature' });
        const [brussels, beside, paris, failing] = [warm('brussels', 50.85), warm('beside', '50.85'), warm('paris', 48.85), warm('failing', 60)];
        await driver.refresh([brussels, beside, paris, failing]);

        expect(test.requests).toHaveLength(3);
        expect(test.notified.toSorted()).toEqual(['beside', 'brussels', 'paris']);
        expect(test.failures).toEqual([{ sourceId: 'failing', reason: 'The weather cannot be had now.' }]);
        expect(await driver.read(beside)).toEqual([{ value: 50.85 }]);
        expect(await driver.read(paris)).toEqual([{ value: 48.85 }]);
        expect(await driver.read(failing)).toBeNull();
    });

    it('gives a tile from before its connection\'s place, and says what one without any needs', async () => {
        const before = source('before', { lat: undefined, lon: undefined, read: 'current', value: 'temperature' });
        const own = source('own', { lat: 48.85, lon: 2.35, read: 'forecast' });
        const old = await started(undefined, { ...CONFIG, ...PLACE });
        await old.driver.refresh([before, own]);
        expect(old.test.requests.map((request) => latitudeIn(request.url))).toEqual(['50.8712', '48.85']);
        expect(await old.driver.read(before)).toEqual([{ value: 11.6 }]);

        const { driver, test } = await started();
        await driver.refresh([before]);
        expect(test.requests).toEqual([]);
        expect(test.failures).toEqual([{ sourceId: 'before', reason: 'this weather has no place yet: fill in its latitude and longitude, in the tile\'s data source' }]);
    });

    it('lists the values with their readings at the place, and without them before there is one', async () => {
        const { driver, test } = await started();
        const temperatureOf = async (chosen: Record<string, unknown>) => (await driver.choices('value', chosen)).find((choice) => choice.value === 'temperature');

        expect(await temperatureOf({ read: 'current' })).toMatchObject({ label: 'Temperature' });
        expect((await temperatureOf({ read: 'current' }))?.detail).toBeUndefined();
        expect(test.requests).toEqual([]);
        expect((await temperatureOf({ ...PLACE, read: 'current' }))?.detail).toBe('11.6 °C');
    });

    it('has no warnings to choose, and says so to a tile from before that shows them', async () => {
        const { driver, test } = await started();
        const values = (await driver.choices('value', { read: 'current' })).map((choice) => choice.value);
        expect(values.filter((value) => value.startsWith('warning'))).toEqual([]);

        await driver.refresh([source('w', { read: 'current', value: 'warning' })]);
        expect(test.notified).toEqual([]);
        expect(test.failures).toEqual([{ sourceId: 'w', reason: 'Tilez no longer has weather warnings: choose another value, or remove this tile' }]);
    });

    it('asks again only after the shorter of its intervals', async () => {
        const { driver, test } = await started(undefined, { ...CONFIG, currentEvery: 20, forecastEvery: 30 });
        const forecast = source('f', { read: 'forecast' });
        await driver.refresh([forecast]);
        vi.setSystemTime(NOW + 18 * 60_000);
        await driver.refresh([forecast]);
        expect(test.requests).toHaveLength(1);
        vi.setSystemTime(NOW + 20 * 60_000);
        await driver.refresh([forecast]);
        expect(test.requests).toHaveLength(2);
    });

    it('has new weather at each turn, also when the answer takes its time', async () => {
        const { driver, test } = await started(() => {
            // The server answers four seconds after it was asked.
            vi.setSystemTime(Date.now() + 4000);

            return { body: JSON.stringify({ location: {}, current: CURRENT, forecast: FORECAST }) };
        });

        for (const turn of [0, 1, 2, 3]) {
            vi.setSystemTime(NOW + turn * 15 * 60_000);
            await driver.refresh([source('f', { read: 'forecast' })]);
        }

        expect(test.requests).toHaveLength(4);
    });

    it('shows a stale answer once, then marks the source failing with the reason, keeping what it showed (SV-16)', async () => {
        let stale = false;
        const { driver, test } = await started(() => ({ body: JSON.stringify({ location: {}, current: CURRENT, forecast: FORECAST, ...(stale ? { stale: 'the weather service\'s daily limit is reached' } : {}) }) }));
        const shown = source('shown', { read: 'forecast' });
        await driver.refresh([shown]);

        stale = true;
        vi.setSystemTime(NOW + 16 * 60_000);
        const fresh = source('new', { read: 'forecast' });
        await driver.refresh([shown, fresh]);
        expect(test.failures).toEqual([{ sourceId: 'shown', reason: 'Tilez Cloud\'s weather is not up to date: the weather service\'s daily limit is reached' }]);
        expect(test.notified).toEqual(['shown', 'new']);
    });

    it('says what is wrong in words a user can act on', async () => {
        const refused = await started(() => ({ status: 429, body: '{"error":"Too many requests from this address; try again in a minute."}' }));
        await refused.driver.refresh([source('t', { read: 'current', value: 'temperature' })]);
        expect(refused.test.failures[0]?.reason).toBe('Too many requests from this address; try again in a minute.');

        const limited = await started(() => ({ status: 503, body: '{"error":"The weather service\'s daily limit is reached; try again tomorrow."}' }));
        await limited.driver.refresh([source('t', { read: 'forecast' })]);
        expect(limited.test.failures[0]?.reason).toBe('The weather service\'s daily limit is reached; try again tomorrow.');

        const home = await started(() => ({ status: 404, body: '{"error":"not found"}' }));
        expect(await home.driver.test()).toEqual({ ok: false, reason: 'This Tilez Hub has no weather service: Tilez Cloud has.' });
    });

    it('tests the connection without a place: that is each tile\'s', async () => {
        const { driver, test } = await started(() => ({ body: '{"services":["prices","weather"]}' }));
        expect(await driver.test()).toEqual({ ok: true, detail: 'Tilez Cloud\'s weather answers. Each tile has its own place.' });
        expect(test.requests.map((request) => request.url)).toEqual([`${SERVER}/api/services`]);

        const without = await started(() => ({ body: '{"services":["prices"]}' }));
        expect(await without.driver.test()).toEqual({ ok: false, reason: 'Tilez Cloud has no weather now.' });
    });

    it('asks Tilez Cloud, whatever server a connection from before names (issue #45)', async () => {
        const { driver, test } = await started(undefined, { ...CONFIG, server: 'https://elsewhere.test' });
        await driver.refresh([source('t', { read: 'current', value: 'temperature' })]);

        expect(test.requests.map((request) => request.url.startsWith(`${SERVER}/api/services/weather?`))).toEqual([true]);
        expect(checkDriverConfig('casa-weather', { ...CONFIG, server: 'https://elsewhere.test' })).toEqual([]);
    });

    it('ignores the service key of a connection from before, which stays a credential in its dashboard (SV-2)', async () => {
        const before = { ...CONFIG, serviceKey: 'csk_made-up-key-for-the-tests-only' };
        const { driver, test } = await started(undefined, before);
        await driver.refresh([source('t', { read: 'current', value: 'temperature' })]);

        expect(test.notified).toEqual(['t']);
        expect(JSON.stringify(test.requests)).not.toContain('csk_');
        expect(checkDriverConfig('casa-weather', before)).toEqual([]);
        expect(driverSecretKeys('casa-weather')).toEqual(['serviceKey']);
        expect(driverSecretKeys('casa-prices')).toEqual(['serviceKey']);
    });

    it('asks for a value only for the current conditions, not for a forecast (issue #19)', () => {
        const form = readForm(BUILT_IN_MANIFESTS['casa-weather'].sourceSchema);
        const value = form.fields.find((field) => field.name === 'value')!;

        expect(fieldState(value, form.fields, { read: 'forecast' }).status).toBe('hidden');
        expect(fieldState(value, form.fields, { read: 'current' }).status).toBe('shown');
    });

    it('asks in the language of the connection, by its two letters', async () => {
        const languageAsked = async (lang: string) : Promise<string | undefined> => {
            const { driver, test } = await started(undefined, { ...CONFIG, lang });
            await driver.refresh([source('f', { read: 'forecast' })]);

            return /[?&]lang=([^&]*)/.exec(test.requests[0]!.url)?.[1];
        };

        expect(await Promise.all(['nl-BE', 'FR', 'pt_br', 'dutch'].map(languageAsked))).toEqual(['nl', 'fr', 'pt', 'en']);
    });

    it('takes the place of OpenWeatherMap\'s driver, which says so', () => {
        expect(BUILT_IN_MANIFESTS).not.toHaveProperty('openweathermap');
        expect(RETIRED_DRIVERS.openweathermap).toMatch(/add a Tilez weather connection/);
    });

    it('needs no settings, takes a connection from before with its place, and reaches only Tilez Cloud', async () => {
        expect(checkDriverConfig('casa-weather', {})).toEqual([]);
        expect(checkDriverConfig('casa-weather', { ...CONFIG, ...PLACE })).toEqual([]);
        expect(BUILT_IN_MANIFESTS['casa-weather'].permissions).toEqual({ hosts: ['cloud.tilezapp.com'], configHosts: [], ws: false, tcp: false });
    });
});

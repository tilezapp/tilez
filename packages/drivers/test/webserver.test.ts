import { describe, expect, it } from 'vitest';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { AmbientWeatherDriver, inFieldOrder, withWeatherFields } from '../src/ambient_weather.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import { numbersOf, readPush, WebserverDriver } from '../src/webserver.ts';

// The receiving drivers (data-logging DL-13 to DL-16): what a device pushes to the hub. The upload
// is Ambient Weather's "Customized" one, as its stations send it, with a made-up passkey.

const AMBIENT = '&stationtype=AMBWeatherV4.2.9&PASSKEY=made-up-passkey&dateutc=2026-11-14+12:00:00&tempinf=72.3&humidityin=45&baromrelin=29.92&baromabsin=29.80'
    + '&tempf=68.0&battout=1&humidity=60&winddir=180&windspeedmph=3.4&windgustmph=5.6&maxdailygust=10.3&hourlyrainin=0.000&eventrainin=0.000&dailyrainin=0.000'
    + '&weeklyrainin=0.120&monthlyrainin=1.020&totalrainin=12.340&solarradiation=512.3&uv=4';

describe('a push, read (data-logging DL-13, DL-15)', () => {
    it('reads a query, a form and JSON, without what identifies the device', () => {
        const fields = readPush(AMBIENT, undefined, undefined);

        expect(fields.tempf).toBe('68.0');
        expect(fields.dateutc).toBe('2026-11-14 12:00:00');
        expect(fields).not.toHaveProperty('PASSKEY');

        // Ecowitt's: a form.
        expect(readPush('', 'PASSKEY=made-up&tempf=50.1&humidity=80', 'application/x-www-form-urlencoded')).toEqual({ tempf: '50.1', humidity: '80' });
        // JSON, by path.
        expect(readPush('', '{"outdoor":{"temperature":10.5,"ok":true},"password":"made-up","name":"garden"}', 'application/json')).toEqual({ 'outdoor.temperature': '10.5', 'outdoor.ok': 'true', name: 'garden' });
        expect(readPush('', '{"broken', 'application/json')).toEqual({});
        expect(numbersOf({ a: '1.5', b: '', c: 'now', d: '-2' })).toEqual({ a: 1.5, d: -2 });
    });

    it("keeps every field, and adds a station's metric values and its dew point", () => {
        const numbers = withWeatherFields(numbersOf(readPush(AMBIENT, undefined, undefined)));

        expect(numbers).not.toHaveProperty('dateutc');
        expect(numbers).not.toHaveProperty('stationtype');
        expect(numbers).toMatchObject({
            tempf: 68,
            tempc: 20,
            tempinc: 22.4,
            baromrelhpa: 1013.2,
            baromabshpa: 1009.1,
            windspeedkph: 5.5,
            windgustkph: 9,
            maxdailygustkph: 16.6,
            dailyrainmm: 0,
            weeklyrainmm: 3,
            monthlyrainmm: 25.9,
            totalrainmm: 313.4,
            dewpointc: 12,
            dewpointf: 53.6,
            uv: 4,
            battout: 1,
        });
        expect(withWeatherFields({ power: 230 })).toEqual({ power: 230 });
        expect(inFieldOrder(['tempf', 'power', 'humidity', 'tempc', 'battery'])).toEqual(['tempc', 'tempf', 'humidity', 'power', 'battery']);
    });
});

describe('the receiving drivers (data-logging DL-13 to DL-16)', () => {
    it('run only on a hub, and reach nothing', () => {
        for (const name of ['webserver', 'ambient-weather'] as const) {
            expect(BUILT_IN_MANIFESTS[name].receives).toBe(true);
            expect(BUILT_IN_MANIFESTS[name].permissions).toMatchObject({ hosts: [], configHosts: [], ws: false, tcp: false });
        }

        expect(BUILT_IN_MANIFESTS.hubitat.receives).toBeUndefined();
    });

    it("Ambient Weather: lists the station's values before a push, and gives each push's values to its sources", async () => {
        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS['ambient-weather'], config: { path: 'station', secret: 'made-up' } });
        const driver = new AmbientWeatherDriver();

        await driver.init({ path: 'station', secret: 'made-up' }, test.host);
        driver.register({ id: 'outside', attribute: 'tempc' });
        driver.register({ id: 'other', attribute: 'nothing' });

        const before = await driver.choices('attribute');

        expect(before.slice(0, 2)).toEqual([
            { value: 'tempc', label: 'Outdoor temperature', gives: { kind: 'number', unit: '°C' } },
            { value: 'tempf', label: 'Outdoor temperature (°F)', gives: { kind: 'number', unit: '°F' } },
        ]);
        expect(await driver.read({ id: 'outside', attribute: 'tempc' })).toBeNull();

        const answer = await driver.receive({ method: 'GET', query: AMBIENT });

        expect(answer.status).toBe(200);
        expect(answer.fields).not.toHaveProperty('PASSKEY');
        expect(answer.values).toMatchObject({ tempf: 68, tempc: 20, dewpointc: 12 });
        expect(test.notified).toEqual(['outside']);
        expect((await driver.read({ id: 'outside', attribute: 'tempc' }))?.[0]?.value).toBe(20);
        expect(await driver.describeSource({ attribute: 'windspeedkph' })).toEqual({ gives: { kind: 'number', unit: 'km/h' }, commands: [] });
        expect((await driver.choices('attribute')).find((choice) => choice.value === 'tempc')?.detail).toBe('20 °C');
    });

    it('Webserver: a field of any name, or a JSON path, by itself; a push without numbers is refused', async () => {
        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.webserver, config: { path: 'meter', secret: 'made-up' } });
        const driver = new WebserverDriver();

        await driver.init({ path: 'meter', secret: 'made-up' }, test.host);
        expect(await driver.choices('attribute')).toEqual([]);

        const answer = await driver.receive({ method: 'POST', query: '', contentType: 'application/json', body: '{"power":{"now":1250},"state":"on"}' });

        expect(answer).toEqual({ status: 200, fields: { 'power.now': '1250', state: 'on' }, values: { 'power.now': 1250 } });
        expect(await driver.choices('attribute')).toEqual([{ value: 'power.now', label: 'power.now', detail: '1250', gives: { kind: 'number' } }]);
        // A station's fields are not converted: this is not one.
        expect((await driver.receive({ method: 'GET', query: 'tempf=50' })).values).toEqual({ tempf: 50 });
        expect(await driver.receive({ method: 'GET', query: 'state=on' })).toEqual({ status: 400, error: 'It holds no numbers.', fields: { state: 'on' } });
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isWeatherForecast, type Reading } from '@tilez/driver-sdk';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { checkDriverConfig } from '../src/config.ts';
import { DemoDriver } from '../src/demo.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import { source } from './support/fake_host.ts';

/** A demo driver at its time now (the test's fake clock), with its host. */
async function demo(config: Record<string, unknown> = {}) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.demo, config, instantSleep: true });
    const driver = new DemoDriver();
    await driver.init(config, test.host);

    return { driver, test };
}

const valueOf = async (driver: DemoDriver, device: string, value: string) : Promise<unknown> => (await driver.read(source(`${device}/${value}`, { device, value })))?.at(-1)?.value;
const numberOf = async (driver: DemoDriver, device: string, value: string) : Promise<number> => Number(await valueOf(driver, device, value));

/** 2026-07-15 13:00 and 2026-01-14 03:00 in Brussels. */
const SUMMER_NOON = Date.UTC(2026, 6, 15, 11, 0);
const WINTER_NIGHT = Date.UTC(2026, 0, 14, 2, 0);

describe('the demo driver (demo-driver spec, issue #32)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(SUMMER_NOON);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('needs no configuration and no network, and refuses a clock that is not a time (DM-2, DM-5)', () => {
        expect(checkDriverConfig('demo', {})).toEqual([]);
        expect(checkDriverConfig('demo', { seed: 'other', clock: '12:30', season: 'summer' })).toEqual([]);
        expect(checkDriverConfig('demo', { clock: '25:00' })).toHaveLength(1);
        expect(BUILT_IN_MANIFESTS.demo.permissions).toMatchObject({ hosts: [], configHosts: [], ws: false, tcp: false });
    });

    it('gives the same values for the same seed and time, and others for another seed (DM-3, DM-4)', async () => {
        const first = (await demo()).driver;
        const second = (await demo()).driver;
        const other = (await demo({ seed: 'elsewhere' })).driver;

        const read = (driver: DemoDriver) => Promise.all([numberOf(driver, 'energy', 'pv'), numberOf(driver, 'weather-station', 'temperature'), numberOf(driver, 'energy', 'house')]);
        expect(await read(first)).toEqual(await read(second));
        expect(await read(other)).not.toEqual(await read(first));
    });

    it('has sun at a summer noon and none at night (DM-10)', async () => {
        const { driver } = await demo();
        expect(await numberOf(driver, 'energy', 'pv')).toBeGreaterThan(300);
        expect(await numberOf(driver, 'weather-station', 'solarRadiation')).toBeGreaterThan(100);

        vi.setSystemTime(WINTER_NIGHT);
        expect(await numberOf(driver, 'energy', 'pv')).toBe(0);
    });

    it('gives the solar tile quantities that add up: the house is solar, plus the grid, plus what the battery gives (DM-10)', async () => {
        const { driver } = await demo();
        for (const time of [SUMMER_NOON, SUMMER_NOON + 7 * 3_600_000, WINTER_NIGHT, WINTER_NIGHT + 10 * 3_600_000]) {
            vi.setSystemTime(time);
            const [pv, house, grid, battery, soc] = await Promise.all([numberOf(driver, 'energy', 'pv'), numberOf(driver, 'energy', 'house'), numberOf(driver, 'energy', 'grid'), numberOf(driver, 'energy', 'batteryPower'), numberOf(driver, 'energy', 'batterySoc')]);
            expect(Math.abs(house - (pv + grid + battery)), new Date(time).toISOString()).toBeLessThanOrEqual(2);
            expect(soc).toBeGreaterThanOrEqual(10);
            expect(soc).toBeLessThanOrEqual(100);
        }
    });

    it('gives the battery\'s power as evcc and the solar tile do: below 0 taking the panels\' surplus, above 0 giving to the house (DM-10)', async () => {
        const { driver } = await demo();
        const signs = new Set<number>();
        for (let hour = 0; hour < 24; hour++) {
            vi.setSystemTime(SUMMER_NOON + (hour - 13) * 3_600_000);
            const [pv, house, battery] = await Promise.all([numberOf(driver, 'energy', 'pv'), numberOf(driver, 'energy', 'house'), numberOf(driver, 'energy', 'batteryPower')]);
            if (battery !== 0) {
                expect(Math.sign(battery), `${hour}:00`).toBe(pv > house ? -1 : 1);
                signs.add(Math.sign(battery));
            }
        }

        expect(signs.has(-1)).toBe(true);
    });

    it('gives a number\'s history: 24 hours every five minutes, ending now (DM-18)', async () => {
        const { driver } = await demo();
        const history = (await driver.read(source('pv', { device: 'energy', value: 'pv', history: '24h' }))) as Reading[];

        // 13:00 is a step's time: the last step is now.
        expect(history).toHaveLength(288);
        expect(history.at(-1)!.time).toBe(SUMMER_NOON);
        expect(history.every((reading, index) => index === 0 || reading.time! > history[index - 1]!.time!)).toBe(true);
        expect(history.at(-1)!.value).toBe(await numberOf(driver, 'energy', 'pv'));
        // Last night: no sun.
        expect(history.some((reading) => reading.value === 0)).toBe(true);
        expect((await driver.read(source('week', { device: 'weather-station', value: 'temperature', history: '7d' })))!).toHaveLength(168);
        vi.setSystemTime(SUMMER_NOON + 90_000);
        const later = (await driver.read(source('pv', { device: 'energy', value: 'pv', history: '1h' }))) as Reading[];
        expect(later.map((reading) => reading.time).slice(-2)).toEqual([SUMMER_NOON + 60_000, SUMMER_NOON + 90_000]);
    });

    it('gives today\'s history from midnight, and yesterday\'s whole, for a graph of today against yesterday (DM-18)', async () => {
        const { driver } = await demo();
        const midnight = Date.UTC(2026, 6, 14, 22, 0);
        const today = (await driver.read(source('today', { device: 'energy', value: 'pvToday', history: 'today' }))) as Reading[];
        const yesterday = (await driver.read(source('yesterday', { device: 'energy', value: 'pvToday', history: 'yesterday' }))) as Reading[];

        // 13:00: 13 hours of five minutes, and midnight.
        expect(today).toHaveLength(157);
        expect([today[0]!.time, today.at(-1)!.time]).toEqual([midnight, SUMMER_NOON]);
        expect(yesterday).toHaveLength(288);
        expect([yesterday[0]!.time, yesterday.at(-1)!.time]).toEqual([midnight - 86_400_000, midnight - 300_000]);
        // The day's yield starts again at midnight.
        expect(today[0]!.value).toBe(0);
        expect(Number(yesterday.at(-1)!.value)).toBeGreaterThan(5);
    });

    it('gives the day\'s lowest and highest temperature and its highest gust so far (DM-12)', async () => {
        const { driver } = await demo();
        const station = (value: string) : Promise<number> => numberOf(driver, 'weather-station', value);
        const [temperature, lowest, highest, gust, highestGust] = await Promise.all([station('temperature'), station('lowestToday'), station('highestToday'), station('gust'), station('highestGustToday')]);

        expect(lowest).toBeLessThanOrEqual(temperature);
        expect(highest).toBeGreaterThanOrEqual(temperature);
        expect(highest - lowest).toBeGreaterThan(2);
        expect(highestGust).toBeGreaterThanOrEqual(gust);
    });

    it('gives a forecast as the forecast tile reads it, and the current weather from it (DM-13)', async () => {
        const { driver } = await demo();
        const forecast = await valueOf(driver, 'weather', 'forecast');

        expect(isWeatherForecast(forecast)).toBe(true);
        if (isWeatherForecast(forecast)) {
            expect(forecast.hourly.length).toBeGreaterThanOrEqual(47);
            expect(forecast.daily).toHaveLength(8);
            expect(forecast.location.timeZone).toBe('Europe/Brussels');
            expect(forecast.units).toEqual({ temperature: '°C', wind: 'km/h', rain: 'mm' });
        }
        expect(typeof await valueOf(driver, 'weather', 'description')).toBe('string');
        expect(await numberOf(driver, 'weather', 'temperature')).toBeCloseTo(await numberOf(driver, 'weather-station', 'temperature'), 0);
    });

    it('switches and dims a light, keeps it in the host\'s storage, and goes back to the routine at its next switch (DM-7, DM-14)', async () => {
        const { driver, test } = await demo();
        const lamp = source('lamp', { device: 'living-lamp', value: 'switch' });

        expect(await valueOf(driver, 'living-lamp', 'switch')).toBe('off');
        expect(await driver.command('on', undefined, lamp)).toBe(true);
        expect(await valueOf(driver, 'living-lamp', 'switch')).toBe('on');
        expect(await driver.command('setLevel', 25, lamp)).toBe(true);
        expect(await valueOf(driver, 'living-lamp', 'level')).toBe(25);
        expect(test.storage.get('demo-state')).toContain('switch:living-lamp');

        // A new connection reads what was kept.
        const again = new DemoDriver();
        await again.init({}, test.host);
        expect(await valueOf(again, 'living-lamp', 'switch')).toBe('on');

        // The routine switches the lamp on after sunset, and off at 23:30: there the command ends.
        vi.setSystemTime(Date.UTC(2026, 6, 15, 21, 40));
        expect(await valueOf(driver, 'living-lamp', 'switch')).toBe('off');
    });

    it('gives the floor lamp colors and white tones and the bedroom light white tones (light-tile.md LT-5)', async () => {
        const { driver } = await demo();
        const lamp = source('lamp', { device: 'living-lamp' });
        const bedroom = source('bedroom', { device: 'bedroom-light' });

        expect(await valueOf(driver, 'living-lamp', 'colorMode')).toBe('CT');
        expect(await valueOf(driver, 'living-lamp', 'colorTemperature')).toBe(2700);
        expect(await driver.command('setColor', '#0A84FF', lamp)).toBe(true);
        expect(await valueOf(driver, 'living-lamp', 'color')).toBe('#0a84ff');
        expect(await valueOf(driver, 'living-lamp', 'colorMode')).toBe('RGB');
        expect(await valueOf(driver, 'living-lamp', 'switch')).toBe('on');
        expect(await driver.command('setColorTemperature', 9000, lamp)).toBe(true);
        expect(await valueOf(driver, 'living-lamp', 'colorTemperature')).toBe(6500);
        expect(await valueOf(driver, 'living-lamp', 'colorMode')).toBe('CT');
        await expect(driver.command('setColor', 'blue', lamp)).rejects.toThrow('#rrggbb');

        // White tones only; a light without either takes neither.
        expect(await driver.command('setColorTemperature', 3000, bedroom)).toBe(true);
        expect(await valueOf(driver, 'bedroom-light', 'colorTemperature')).toBe(3000);
        expect(await driver.command('setColor', '#ff0000', bedroom)).toBe(false);
        expect(await driver.command('setColorTemperature', 3000, source('desk', { device: 'desk-lamp' }))).toBe(false);
    });

    it('sets the set point and the thermostat\'s mode, and refuses what a device does not take (DM-9, DM-14)', async () => {
        const { driver } = await demo();
        const thermostat = source('setpoint', { device: 'thermostat', value: 'setpoint' });

        expect(await driver.command('set_setpoint', 21.3, thermostat)).toBe(true);
        expect(await numberOf(driver, 'thermostat', 'setpoint')).toBe(21.5);
        expect(await driver.command('set_mode', 'cool', thermostat)).toBe(true);
        expect(await valueOf(driver, 'thermostat', 'mode')).toBe('cool');
        // Read whole, it is a thermostat (device-roles.md DR-5); off is its state when off.
        expect(await driver.describeSource({ device: 'thermostat' })).toMatchObject({ gives: { kind: 'thermostat' } });
        expect(await driver.command('set_mode', 'off', thermostat)).toBe(true);
        expect((await driver.read(source('whole', { device: 'thermostat' })))?.[0]?.value).toMatchObject({ setpoint: 21.5, mode: 'off', state: 'off', temperature: expect.any(Number) });
        await expect(driver.command('set_mode', 'warm', thermostat)).rejects.toThrow(/set_mode takes/);
        expect(await driver.command('on', undefined, thermostat)).toBe(false);
        await expect(driver.command('on', undefined, source('broken', { device: 'broken-plug' }))).rejects.toThrow(/does not answer/);
    });

    it('sets the car charger\'s mode, for a status tile with a command (DM-12)', async () => {
        const { driver } = await demo();
        const charger = source('mode', { device: 'ev-charger', value: 'mode' });

        expect(await valueOf(driver, 'ev-charger', 'mode')).toBe('pv');
        const pastHour = () => driver.read(source('soc', { device: 'energy', value: 'batterySoc', history: '1h' }));
        const before = await pastHour();
        expect(await driver.command('mode', 'now', charger)).toBe(true);
        // On a live clock the past stays as it was: the battery's last hour is the same.
        expect(await pastHour()).toEqual(before);
        expect(await valueOf(driver, 'ev-charger', 'mode')).toBe('now');
        const { commands } = await driver.describeSource({ device: 'ev-charger', value: 'mode' });
        expect(commands.find((command) => command.name === 'mode')?.argument?.values?.map((value) => value.label)).toEqual(['Off', 'Fast', 'Solar', 'Smart']);
    });

    it('charges in smart mode from the grid while the price is low, and stops at the charge limit (DM-12, as evcc 0.316)', async () => {
        vi.setSystemTime(WINTER_NIGHT);
        const { driver } = await demo();
        const charger = source('mode', { device: 'ev-charger', value: 'mode' });
        /** A command shows from the next five-minute step of the day's energy. */
        const later = () : void => {
            vi.setSystemTime(Date.now() + 10 * 60_000);
        };

        // A night price, and a car at home that is not full.
        expect(await numberOf(driver, 'energy-prices', 'now')).toBeLessThanOrEqual(0.2);
        expect(await valueOf(driver, 'ev-charger', 'connected')).toBe('connected');
        expect(await numberOf(driver, 'ev-charger', 'limitSoc')).toBe(90);
        await driver.command('limitsoc', 100, charger);
        expect(await numberOf(driver, 'ev-charger', 'soc')).toBeLessThan(100);

        await driver.command('mode', 'smart', charger);
        later();
        expect(await numberOf(driver, 'ev-charger', 'power')).toBe(7400);

        // Solar alone charges nothing at night.
        await driver.command('mode', 'pv', charger);
        later();
        expect(await numberOf(driver, 'ev-charger', 'power')).toBe(0);

        // A limit below the car's charge stops smart charging.
        await driver.command('mode', 'smart', charger);
        expect(await driver.command('limitsoc', 12, charger)).toBe(true);
        later();
        expect(await numberOf(driver, 'ev-charger', 'limitSoc')).toBe(20);
        expect(await numberOf(driver, 'ev-charger', 'power')).toBe(0);

        await expect(driver.command('limitsoc', 'full', charger)).rejects.toThrow(/limitsoc takes a percentage/);
        const { commands } = await driver.describeSource({ device: 'ev-charger', value: 'limitSoc' });
        expect(commands.find((command) => command.name === 'limitsoc')?.argument).toEqual({ kind: 'number', unit: '%', min: 20, max: 100, step: 5 });
    });

    it('shows a fixed time of day in summer or winter, for screenshots (DM-5)', async () => {
        vi.setSystemTime(WINTER_NIGHT);
        const { driver } = await demo({ clock: '12:30', season: 'summer' });

        expect((await driver.test())).toMatchObject({ ok: true, detail: expect.stringMatching(/it is 12:[34]\d there/) });
        expect(await numberOf(driver, 'energy', 'pv')).toBeGreaterThan(0);
        expect(await numberOf(driver, 'thermostat', 'setpoint')).toBe(24);
    });

    it('gives the prices to come, with the lowest and the highest among them (DM-12)', async () => {
        const { driver } = await demo();
        const prices = (await driver.read(source('prices', { device: 'energy-prices', value: 'toCome' }))) as Reading[];
        const values = prices.map((reading) => Number(reading.value));

        // After 13:00 until tomorrow night, in quarters of an hour, and one at the last one's end.
        expect(prices.length).toBeGreaterThan(40);
        expect(prices.at(-1)!.time! - prices.at(-2)!.time!).toBe(15 * 60_000);
        expect(await numberOf(driver, 'energy-prices', 'lowest')).toBe(Math.min(...values));
        expect(await numberOf(driver, 'energy-prices', 'highest')).toBe(Math.max(...values));
    });

    it('gives today\'s prices with the past slots, and tomorrow\'s once out at 13:00, as Tilez energy prices (DM-12)', async () => {
        const history = async (driver: DemoDriver, value: string) : Promise<number[]> => ((await driver.read(source(value, { device: 'energy-prices', value }))) as Reading[]).map((reading) => Number(reading.value));
        const midnight = Date.UTC(2026, 6, 14, 22, 0);

        // 10:00: today's 96 quarters from midnight, and one at the last one's end; nothing of tomorrow yet.
        vi.setSystemTime(Date.UTC(2026, 6, 15, 8, 0));
        const { driver } = await demo();
        const today = (await driver.read(source('today', { device: 'energy-prices', value: 'today' }))) as Reading[];
        expect(today).toHaveLength(97);
        expect(today[0]!.time).toBe(midnight);
        const values = today.slice(0, -1).map((reading) => Number(reading.value));
        expect(await numberOf(driver, 'energy-prices', 'lowestToday')).toBe(Math.min(...values));
        expect(await numberOf(driver, 'energy-prices', 'highestToday')).toBe(Math.max(...values));
        expect(await numberOf(driver, 'energy-prices', 'averageToday')).toBeCloseTo(values.reduce((sum, value) => sum + value, 0) / values.length, 4);
        expect(await driver.read(source('tomorrow', { device: 'energy-prices', value: 'tomorrow' }))).toEqual([]);
        expect(await driver.read(source('lowestTomorrow', { device: 'energy-prices', value: 'lowestTomorrow' }))).toEqual([]);
        expect(await history(driver, 'todayAndTomorrow')).toHaveLength(97);

        // 14:00: tomorrow's are out.
        vi.setSystemTime(Date.UTC(2026, 6, 15, 12, 0));
        const tomorrow = await history(driver, 'tomorrow');
        expect(tomorrow).toHaveLength(97);
        expect(await numberOf(driver, 'energy-prices', 'lowestTomorrow')).toBe(Math.min(...tomorrow.slice(0, -1)));
        expect(await history(driver, 'todayAndTomorrow')).toHaveLength(193);
        // The prices to come are the same slots from now on.
        expect((await history(driver, 'toCome')).length).toBeLessThan(193);
    });

    it('has a garden camera whose snapshot is a picture in the app\'s files, for the image tile (image-tile.md IM-9)', async () => {
        const { driver } = await demo();

        expect(await valueOf(driver, 'garden-camera', 'snapshot')).toBe('demo/garden-camera.jpg');
        expect(await driver.describeSource({ device: 'garden-camera', value: 'snapshot' })).toMatchObject({ gives: { kind: 'image' } });
        expect((await driver.choices('value', { device: 'garden-camera' }))[0]).toMatchObject({ value: 'snapshot', label: 'Snapshot', detail: 'a picture, for the image tile', gives: { kind: 'image' } });
        expect((await driver.choices('device', {})).find((device) => device.value === 'garden-camera')).toMatchObject({ detail: 'Camera · Garden', offers: expect.arrayContaining(['image']) });
    });

    it('lists its devices with their kind and room, and their values with what they give (DM-17, DM-19)', async () => {
        const { driver } = await demo();
        const devices = await driver.choices('device', {});
        const values = await driver.choices('value', { device: 'thermostat' });

        expect(devices.find((device) => device.value === 'living-ceiling')).toMatchObject({ label: 'Ceiling light', detail: 'Dimmer · Living room', offers: expect.arrayContaining(['onOff', 'level']) });
        expect(devices.find((device) => device.value === 'weather')?.offers).toContain('forecast');
        expect(values.find((value) => value.value === 'temperature')).toMatchObject({ gives: { kind: 'number', unit: '°C' }, detail: expect.stringMatching(/°C$/) });
        expect((await driver.describeSource({ device: 'thermostat', value: 'setpoint' })).commands.map((command) => command.name)).toEqual(['set_setpoint', 'set_mode', 'refresh']);
        expect(await driver.describeSource({ device: 'living-air' })).toMatchObject({ gives: { kind: 'record' } });
        // Lights are lights whole (device-roles.md DR-2); a plug is a record of its values.
        expect(await driver.describeSource({ device: 'living-lamp' })).toMatchObject({ gives: { kind: 'light' } });
        expect(devices.find((device) => device.value === 'kitchen-light')?.offers?.[0]).toBe('light');
        expect(await driver.describeSource({ device: 'coffee-machine' })).toMatchObject({ gives: { kind: 'record' } });
        expect((await driver.read(source('air', { device: 'living-air' })))?.[0]?.value).toMatchObject({ co2: expect.any(Number), pm25: expect.any(Number), tvoc_ppb: expect.any(Number) });
    });

    it('fails the broken plug\'s readings now and then, and a device it does not have (DM-16)', async () => {
        const { driver, test } = await demo();
        const broken = source('broken', { device: 'broken-plug', value: 'switch' });
        driver.register(broken);
        for (let minute = 0; minute < 60; minute += 2) {
            vi.setSystemTime(SUMMER_NOON + minute * 60_000);
            await driver.refresh([broken]);
        }
        await driver.refresh([source('nothing', { device: 'garden-gnome' })]);

        expect(test.failures.filter((failure) => failure.sourceId === 'broken').length).toBeGreaterThan(0);
        expect(test.notified.filter((id) => id === 'broken').length).toBeGreaterThan(0);
        expect(test.failures.at(-1)).toMatchObject({ sourceId: 'nothing', reason: expect.stringContaining('garden-gnome') });
    });
});

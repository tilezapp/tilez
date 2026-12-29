import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EsphomeDriver, givesOf, METRICS_EVERY_MS, valueOf } from '../src/esphome.ts';
import { readMetricsPage } from '../src/esphome_metrics.ts';
import waterLevel from './fixtures/esphome/water_level_metrics.txt?raw';
import { fakeHost, source } from './support/fake_host.ts';

// The page a real water level sensor gave (esphome-driver spec §1.3), and lines in the format of
// ESPHome's `prometheus_handler.cpp` for what that device does not have.

const LABELS = 'node="test-node",friendly_name="Test Node"';

const MORE = [
    `esphome_light_state{id="lamp",${LABELS},name="Lamp"} 1`,
    `esphome_light_color{id="lamp",${LABELS},name="Lamp",channel="brightness"} 0.5`,
    `esphome_light_color{id="lamp",${LABELS},name="Lamp",channel="r"} 0.5`,
    `esphome_light_color{id="lamp",${LABELS},name="Lamp",channel="g"} 0.25`,
    `esphome_light_color{id="lamp",${LABELS},name="Lamp",channel="b"} 0`,
    `esphome_climate_setting{id="ac",${LABELS},name="AC",category="mode",setting_value="HEAT"} 1.0`,
    `esphome_climate_value{id="ac",${LABELS},name="AC",category="maximum_temperature"} 30.0`,
    `esphome_climate_value{id="ac",${LABELS},name="AC",category="minimum_temperature"} 17.0`,
    `esphome_climate_value{id="ac",${LABELS},name="AC",category="current_temperature"} 21.5`,
    `esphome_climate_failed{id="ac",${LABELS},name="AC",category="current_temperature"} 0.0`,
    `esphome_climate_value{id="ac",${LABELS},name="AC",category="target_temperature"} 22.0`,
    `esphome_climate_setting{id="ac",${LABELS},name="AC",category="action",setting_value="HEATING"} 1.0`,
    `esphome_climate_setting{id="ac",${LABELS},name="AC",category="fan_mode",setting_value="AUTO"} 1.0`,
    `esphome_climate_failed{id="ac",${LABELS},name="AC",category="fan_mode"} 0.0`,
    `esphome_climate_failed{id="ac",${LABELS},name="AC",category="all"} 0.0`,
    `esphome_cover_value{id="blind",${LABELS},name="Blind"} 0.4`,
    `esphome_cover_failed{id="blind",${LABELS},name="Blind"} 0`,
    `esphome_fan_value{id="fan",${LABELS},name="Fan"} 1`,
    `esphome_fan_failed{id="fan",${LABELS},name="Fan"} 0`,
    `esphome_switch_value{id="relay",${LABELS},name="Relay"} 0`,
    `esphome_switch_failed{id="relay",${LABELS},name="Relay"} 0`,
    `esphome_text_sensor_value{id="ip",${LABELS},name="IP",value="10.0.0.9"} 1.0`,
    `esphome_text_sensor_failed{id="ip",${LABELS},name="IP"} 0`,
    `esphome_select_value{id="speed",${LABELS},name="Speed",value="Fast"} 1.0`,
    `esphome_select_failed{id="speed",${LABELS},name="Speed"} 0`,
    `esphome_sensor_failed{id="pressure",${LABELS},name="Pressure"} 1`,
    `esphome_lock_value{id="door",${LABELS},name="Door"} 1`,
    `esphome_text_value{id="note",${LABELS},name="Note",value="hi"} 1.0`,
].join('\n');

const CONFIG = { host: '10.0.0.5', via: 'metrics' };
const PAGE_URL = 'http://10.0.0.5/metrics';

describe('an ESPHome /metrics page (EH-11)', () => {
    it('reads a real water level sensor: its name, and its entities in the page\'s order', () => {
        const page = readMetricsPage(waterLevel);

        expect(page.friendlyName).toBe('Water Level');
        expect(page.node).toBe('water-level');
        expect(page.entities.map((entity) => `${entity.domain}/${entity.name}`)).toEqual([
            'sensor/Sensor Voltage',
            'sensor/Loop Current',
            'sensor/Water Level',
            'sensor/Water Depth',
            'sensor/WiFi Signal',
            'sensor/Uptime',
            'binary_sensor/Sensor Fault',
            'number/Calibration Empty Voltage',
            'number/Calibration Full Voltage',
        ]);
    });

    it('gives each value as the API would, with a sensor\'s unit and decimals as written', () => {
        const page = readMetricsPage(waterLevel);
        const values = page.entities.map((entity, index) => valueOf(entity, page.states[index]));

        expect(values).toEqual([0.979, 8.16, 99, 130, -74, 604, 'off', 0.48, 0.982667]);
        expect(page.entities[1]).toMatchObject({ domain: 'sensor', unit: 'mA', objectId: 'loop_current', category: 'none' });
    });

    it('gives a sensor\'s decimals as the page writes it, and none for one without a value (driver-setup DS-9)', () => {
        const page = readMetricsPage(waterLevel);
        const failed = readMetricsPage(MORE).entities.find((entity) => entity.name === 'Pressure')!;

        expect(page.entities.slice(0, 3).map(givesOf)).toEqual([
            { kind: 'number', unit: 'V', decimals: 3 },
            { kind: 'number', unit: 'mA', decimals: 2 },
            { kind: 'number', unit: '%', decimals: 0 },
        ]);
        expect(givesOf(failed)).toEqual({ kind: 'number' });
        // A number is written with six decimals whatever it shows: none is passed on.
        expect(givesOf(page.entities[7]!)).toEqual({ kind: 'number' });
    });

    it('reads lights, climates, covers, fans, switches, texts and selects, and leaves out what the driver does not read', () => {
        const page = readMetricsPage(MORE);
        const byName = new Map(page.entities.map((entity, index) => [entity.name, valueOf(entity, page.states[index])]));

        expect([...byName.keys()]).toEqual(['Lamp', 'AC', 'Blind', 'Fan', 'Relay', 'IP', 'Speed', 'Pressure']);
        // r 0.5 and g 0.25 are the color times its brightness: at its brightest, #ff8000.
        expect(byName.get('Lamp')).toEqual({ switch: 'on', level: 50, color: '#ff8000', colorMode: 'RGB' });
        expect(byName.get('AC')).toEqual({ temperature: 21.5, setpoint: 22, mode: 'heat', unit: '°C', state: 'heating', action: 'heating', fanMode: 'auto' });
        expect(byName.get('Blind')).toEqual({ position: 40, state: 'open' });
        expect(byName.get('Fan')).toBe('on');
        expect(byName.get('Relay')).toBe('off');
        expect(byName.get('IP')).toBe('10.0.0.9');
        expect(byName.get('Speed')).toBe('Fast');
        expect(byName.get('Pressure')).toBeUndefined();
    });

    it('reads a page with nothing of ESPHome\'s as no device', () => {
        expect(readMetricsPage('# HELP up\nup 1\n')).toEqual({ friendlyName: undefined, node: undefined, entities: [], states: [] });
    });
});

describe('EsphomeDriver through /metrics (EH-11)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    async function started(answers: Parameters<typeof fakeHost>[2], config: Record<string, unknown> = CONFIG) {
        const fake = fakeHost('esphome', config, answers);
        const driver = new EsphomeDriver();
        await driver.init(config, fake.host);

        return { driver, fake };
    }

    it('reads its sources from the page, and the page again only every 15 s (QE-8)', async () => {
        const { driver, fake } = await started({ [PAGE_URL]: { body: waterLevel } });
        const level = source('l', { entity: 'sensor/Water Level' });
        const pressure = source('p', { entity: 'sensor/Pressure' });
        driver.register(level);
        driver.register(pressure);

        await driver.refresh([level, pressure]);
        await driver.refresh([level]);

        expect(await driver.read(level)).toEqual([{ value: 99 }]);
        expect(fake.notified).toEqual(['l', 'l']);
        expect(fake.failed).toEqual(['p: the device has no sensor/Pressure']);
        expect(fake.calls.map((call) => call.url)).toEqual([PAGE_URL]);

        vi.advanceTimersByTime(METRICS_EVERY_MS);
        await driver.refresh([level]);

        expect(fake.calls).toHaveLength(2);
    });

    it('takes the port it is given', async () => {
        const { driver, fake } = await started({ 'http://10.0.0.5:8080/metrics': { body: waterLevel } }, { ...CONFIG, port: 8080 });

        expect(await driver.test()).toEqual({ ok: true, detail: 'Water Level, through /metrics: 9 entities.' });
        expect(fake.calls.map((call) => call.url)).toEqual(['http://10.0.0.5:8080/metrics']);
    });

    it('offers the entities, without commands, and refuses one', async () => {
        const { driver } = await started({ [PAGE_URL]: { body: MORE } });

        expect((await driver.choices('entity')).slice(0, 2)).toEqual([
            { value: 'light/Lamp', label: 'Lamp', detail: 'Light · on, 50 %', gives: { kind: 'light' } },
            { value: 'climate/AC', label: 'AC', detail: 'Climate · heat, 21.5 °C, set to 22 °C', gives: { kind: 'thermostat' } },
        ]);
        expect(await driver.describeSource({ entity: 'switch/Relay' })).toEqual({ gives: { kind: 'onOff' }, label: 'Relay', commands: [] });
        await expect(driver.command('on', undefined, source('r', { entity: 'switch/Relay' }))).rejects.toThrow('This connection is read only');
    });

    it('says a device without the page needs prometheus: in its YAML', async () => {
        const { driver } = await started({ [PAGE_URL]: { status: 404, body: 'Not Found' } });

        expect(await driver.test()).toEqual({ ok: false, reason: expect.stringContaining('Read only needs prometheus: and web_server: in the device') });
    });

    it('says a page that is not an ESPHome device\'s is not one', async () => {
        const { driver } = await started({ [PAGE_URL]: { body: 'up 1\n' } });

        expect(await driver.test()).toEqual({ ok: false, reason: `${PAGE_URL} is not an ESPHome device's /metrics page.` });
    });

    it('fails its sources with why while the page cannot be read, and reads it again 15 s later', async () => {
        let isUp = false;
        const { driver, fake } = await started(() => {
            if (!isUp) {
                throw new Error('connect ETIMEDOUT');
            }

            return { body: waterLevel };
        });
        const level = source('l', { entity: 'sensor/Water Level' });
        driver.register(level);

        await driver.refresh([level]);
        isUp = true;
        await driver.refresh([level]);

        expect(fake.failed).toEqual(['l: connect ETIMEDOUT', 'l: connect ETIMEDOUT']);
        expect(fake.calls).toHaveLength(1);

        vi.advanceTimersByTime(METRICS_EVERY_MS);
        await driver.refresh([level]);

        expect(fake.notified).toEqual(['l']);
    });

    it('reaches only the device its connection names', async () => {
        const fake = fakeHost('esphome', CONFIG, { 'http://10.0.0.6': { body: waterLevel } });
        const driver = new EsphomeDriver();
        await driver.init({ ...CONFIG, host: '10.0.0.6' }, fake.host);

        expect(await driver.test()).toMatchObject({ ok: false, reason: expect.stringContaining('not permitted') });
    });
});

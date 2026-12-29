import { describe, expect, it } from 'vitest';
import { isFormComplete, readForm, setField, type FormField } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { AirGradientDriver } from '../src/airgradient.ts';
import { AnnaDriver } from '../src/anna.ts';
import { HomeWizardP1Driver } from '../src/homewizard_p1.ts';
import { HubitatDriver } from '../src/hubitat.ts';
import { InfluxDriver } from '../src/influx.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import devicesAll from './fixtures/hubitat/devices-all.json' with { type: 'json' };
import devices from './fixtures/hubitat/devices.json' with { type: 'json' };
import { fakeHost } from './support/fake_host.ts';

// What the built-in drivers say about their sources (dashboard-editor spec §6.1, M-1 to M-3, M-6,
// M-7), from answers in the systems' own formats.

describe('the built-in drivers\' source schemas (M-1)', () => {
    it("list each driver's parameters in the order they are chosen, with what is listed, what is fixed and what each waits for (§5.6)", () => {
        const line = (field: FormField) : string => {
            const how = field.kind === 'fixed' ? `= ${String(field.value)}` : field.kind === 'choice' ? (field.isListed ? 'listed' : (field.values ?? []).join('|')) : field.kind === 'text' ? field.valueType : field.kind;
            const waits = field.dependsOn.length > 0 ? `, after ${field.dependsOn.join(', ')}` : '';

            return `${field.name} (${field.title}): ${how}${field.isRequired ? '' : ', optional'}${waits}`;
        };
        const summary = (id: keyof typeof BUILT_IN_MANIFESTS) : string[] => readForm(BUILT_IN_MANIFESTS[id].sourceSchema).fields.map(line);

        expect(summary('hubitat')).toEqual(['device (Device): listed', 'attribute (Value): listed, optional, after device', 'refreshInterval (Refresh every): number, optional']);
        expect(summary('homewizardp1')).toEqual(['tag (Tag): = device', 'tagValue (Meter): listed', 'attribute (Value): listed, after tagValue']);
        expect(summary('anna')).toEqual(['tag (Tag): = device', 'tagValue (Device): listed', 'attribute (Value): listed, optional, after tagValue']);
        expect(summary('airgradient')).toEqual(['attribute (Value): listed']);

        // InfluxDB: two ways (F-3), and "Refresh every" beside them.
        const influx = readForm(BUILT_IN_MANIFESTS.influx.sourceSchema);
        expect(influx.fields.map(line)).toEqual(['refreshInterval (Refresh every): number, optional']);
        expect(influx.alternatives?.map((way) => [way.title, ...way.form.fields.map(line)])).toEqual([
            [
                'Measurement and field',
                'measurement (Measurement): listed',
                'field (Field): listed, after measurement',
                'where (Filters): list, optional, after measurement',
                'func (Calculation): last|mean|min|max|sum, optional, after field',
                'period (Period): string, optional, after field',
                'grouping (Group by): string, optional, after field',
                'tz (Time zone): string, optional, after field',
            ],
            ['Query', 'query (Query): string'],
        ]);

        // EVCC: a value of the state, or a tariff (evcc-driver spec EV-19).
        const evcc = readForm(BUILT_IN_MANIFESTS.evcc.sourceSchema);
        expect(evcc.fields.map(line)).toEqual(['refreshInterval (Refresh every): number, optional']);
        expect(evcc.alternatives?.map((way) => [way.title, ...way.form.fields.map(line)])).toEqual([
            ['A value', 'part (Part): listed', 'value (Value): listed, optional, after part'],
            ['Prices', 'tariff (Tariff): listed', 'read (Show): rates|current|next|lowest|highest|average, optional, after tariff'],
        ]);

        // Homey: a device, or a variable (homey-driver spec HO-17).
        const homey = readForm(BUILT_IN_MANIFESTS.homey.sourceSchema);
        expect(homey.fields.map(line)).toEqual(['flow (Flow): listed, optional', 'refreshInterval (Refresh every): number, optional']);
        expect(homey.alternatives?.map((way) => [way.title, ...way.form.fields.map(line)])).toEqual([
            ['Device', 'device (Device): listed', 'capability (Value): listed, optional, after device'],
            ['Variable', 'device (device): = variables', 'capability (Variable): listed'],
        ]);
    });
});

describe('Hubitat: devices, then attributes (M-2, M-3)', () => {
    const CONFIG = { host: '10.0.0.5', appId: 4, token: 'tok' };
    const API = 'http://10.0.0.5/apps/api/4';
    const started = async (http: Record<string, RecordedResponse> = { [`${API}/devices/all`]: { body: JSON.stringify(devicesAll) }, [`${API}/devices?`]: { body: JSON.stringify(devices) } }) => {
        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.hubitat, config: CONFIG, http });
        const driver = new HubitatDriver();
        await driver.init(CONFIG, test.host);

        return { driver, test };
    };

    it('lists the devices with kind and room, then a device\'s attributes with their values', async () => {
        const { driver } = await started();

        expect(await driver.choices('device', {})).toEqual([
            { value: '7', label: 'Light | Bureau', detail: 'Virtual Switch · Office', offers: ['record', 'onOff'] },
            { value: '8', label: 'Light | Bathroom', detail: 'Virtual Switch · Badkamer', offers: ['record', 'onOff'] },
        ]);
        // `dataType` and `values` are in the Maker API's attributes too, but are not attributes.
        expect(await driver.choices('attribute', { device: '7' })).toEqual([{ value: 'switch', label: 'switch', detail: 'off', gives: { kind: 'onOff' } }]);
        await expect(driver.choices('attribute', {})).rejects.toThrow('choose a device first');
        await expect(driver.choices('attribute', { device: '99' })).rejects.toThrow('the hub has no device 99');
    });

    it('says what an attribute gives and which commands the device takes', async () => {
        const { driver } = await started();

        expect(await driver.describeSource({ device: '7', attribute: 'switch' })).toEqual({
            gives: { kind: 'onOff' },
            commands: [{ name: 'off' }, { name: 'on' }, { name: 'refresh' }],
        });
        expect((await driver.describeSource({ device: '7' })).gives).toEqual({ kind: 'record' });
    });

    it('gives a device that switches and dims, or has white tones or colors, whole as a light (device-roles.md §3)', async () => {
        const bulb = { id: '9', name: 'Bulb', label: 'Lamp', type: 'Generic Zigbee RGBW Light', attributes: { switch: 'off', level: '40', colorTemperature: 2700 }, commands: [{ command: 'on' }] };
        const { driver } = await started({
            [`${API}/devices/all`]: { body: JSON.stringify([...devicesAll, bulb]) },
            [`${API}/devices?`]: { body: JSON.stringify([...devices, { id: '9', name: 'Bulb', label: 'Lamp', type: 'Generic Zigbee RGBW Light' }]) },
        });

        expect((await driver.choices('device', {})).find((choice) => choice.value === '9')?.offers?.[0]).toBe('light');
        expect((await driver.describeSource({ device: '9' })).gives).toEqual({ kind: 'light' });
        expect((await driver.describeSource({ device: '9', attribute: 'level' })).gives).toEqual({ kind: 'level', unit: '%' });
    });

    it('tests the connection by listing the devices, and says why it failed', async () => {
        expect(await (await started()).driver.test()).toEqual({ ok: true, detail: 'The hub lists 2 devices for this Maker API app.' });
        expect(await (await started({ [`${API}/devices?`]: { status: 401, body: '' } })).driver.test()).toEqual({ ok: false, reason: 'devices answered 401' });
    });
});

describe('the polled drivers: their readings, with units (M-2, M-3, M-6)', () => {
    it('HomeWizard P1: the meters, then a meter\'s readings', async () => {
        const fake = fakeHost('homewizardp1', { host: '10.0.0.2' }, {
            'http://10.0.0.2/api/v1/data': { body: JSON.stringify({ active_power_w: 512, total_power_import_kwh: 5583.912, external: [{ type: 'water_meter', value: 123.4 }] }) },
        });
        const driver = new HomeWizardP1Driver();
        await driver.init({ host: '10.0.0.2' }, fake.host);

        expect(await driver.choices('tagValue', {})).toEqual([
            { value: 'water', label: 'Water', offers: ['record', 'number'] },
            { value: 'power', label: 'Electricity', offers: ['record', 'number'] },
        ]);
        // `external` is a list, not a value: left out.
        const power = await driver.choices('attribute', { tag: 'device', tagValue: 'power' });
        expect(power.map((choice) => `${choice.value}: ${choice.detail ?? ''}`)).toEqual([
            'active_power_w: 512 W',
            'total_power_import_kwh: 5583.91 kWh',
            'power: 512 W',
            'energy: 5583.91 kWh',
            'current: no value now',
        ]);
        expect(await driver.describeSource({ tag: 'device', tagValue: 'water', attribute: 'water_volume' })).toEqual({ gives: { kind: 'number', unit: 'm³' }, commands: [] });
        // One poll answered all three questions.
        expect(fake.calls).toHaveLength(1);
        expect(await driver.test()).toEqual({ ok: true, detail: 'Read 2 readings.' });
    });

    it('Anna: the devices, their readings, and the set point\'s command', async () => {
        const appliances = `<appliances>
  <appliance id='2'><type>thermostat</type><logs>
    <point_log id='e'><type>temperature</type><period><measurement>22.87</measurement></period></point_log>
    <point_log id='f'><type>thermostat</type><period><measurement>22.00</measurement></period></point_log>
  </logs></appliance>
</appliances>`;
        const fake = fakeHost('anna', { host: '10.0.0.3' }, { 'http://10.0.0.3/core/appliances': { body: appliances } });
        const driver = new AnnaDriver();
        await driver.init({ host: '10.0.0.3' }, fake.host);

        // The thermostat read whole is one (device-roles.md DR-2).
        expect(await driver.choices('tagValue', {})).toEqual([{ value: 'thermostat', label: 'Thermostat', offers: ['thermostat', 'number'] }]);
        expect((await driver.describeSource({ tag: 'device', tagValue: 'thermostat' })).gives).toEqual({ kind: 'thermostat' });
        driver.register({ id: 'whole', tag: 'device', tagValue: 'thermostat' });
        expect((await driver.read({ id: 'whole', tag: 'device', tagValue: 'thermostat' }))?.[0]?.value).toEqual({ temperature: 22.87, setpoint: 22 });
        expect(await driver.choices('attribute', { tag: 'device', tagValue: 'thermostat' })).toEqual([
            { value: 'temperature', label: 'temperature', detail: '22.87 °C', gives: { kind: 'number', unit: '°C' } },
            { value: 'setpoint', label: 'setpoint', detail: '22 °C', gives: { kind: 'number', unit: '°C' } },
        ]);
        expect((await driver.describeSource({ tag: 'device', tagValue: 'thermostat', attribute: 'setpoint' })).commands).toEqual([
            { name: 'set_setpoint', label: 'Set the temperature', argument: { kind: 'number', unit: '°C', min: 4, max: 30, step: 0.5 } },
        ]);
    });

    it('AirGradient: its values under plain names and its own, polled once when asked first', async () => {
        const fake = fakeHost('airgradient', { host: '10.0.0.4' }, {
            'http://10.0.0.4/measures/current': { body: JSON.stringify({ rco2: 700, pm02Compensated: 1.5, tvocIndex: 350, noxIndex: 1, pm10: 2, pm01: 1 }) },
        });
        const driver = new AirGradientDriver();
        await driver.init({ host: '10.0.0.4' }, fake.host);

        const choices = await driver.choices('attribute', {});
        expect(choices.find((choice) => choice.value === 'co2')).toEqual({ value: 'co2', label: 'co2', detail: '700 ppm', gives: { kind: 'number', unit: 'ppm' } });
        expect(choices.find((choice) => choice.value === 'rco2')).toEqual({ value: 'rco2', label: 'rco2', detail: '700 ppm', gives: { kind: 'number', unit: 'ppm' } });
        expect(choices.some((choice) => choice.value.endsWith('_trend'))).toBe(false);
        expect(fake.calls).toHaveLength(1);
        expect(await driver.describeSource({ attribute: 'pm25' })).toEqual({ gives: { kind: 'number', unit: 'µg/m³' }, commands: [] });
    });

    it('a meter that does not answer: the test says why, the choices fail with it', async () => {
        const fake = fakeHost('homewizardp1', { host: '10.0.0.2' }, { 'http://10.0.0.2/': { status: 503, body: '' } });
        const driver = new HomeWizardP1Driver();
        await driver.init({ host: '10.0.0.2' }, fake.host);

        expect(await driver.test()).toEqual({ ok: false, reason: '/api/v1/data answered 503' });
        await expect(driver.choices('tagValue', {})).rejects.toThrow('/api/v1/data answered 503');
    });
});

describe('InfluxDB: measurements, then fields (M-2, M-3)', () => {
    const CONFIG = { url: 'http://10.0.0.6:8086', database: 'home', token: 'tok' };
    const BASE = 'http://10.0.0.6:8086/query?org=&db=home';
    const answer = (columns: string[], values: unknown[][]) : string => JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'measurements', columns, values }] }] });

    it('lists the measurements and a measurement\'s fields from the server', async () => {
        const fake = fakeHost('influx', CONFIG, {
            [`${BASE}&q=${encodeURIComponent('SHOW MEASUREMENTS')}`]: { body: answer(['name'], [['power'], ['solar']]) },
            [`${BASE}&q=${encodeURIComponent('SHOW FIELD KEYS FROM "solar"')}`]: { body: answer(['fieldKey', 'fieldType'], [['yield', 'float'], ['status', 'string']]) },
        });
        const driver = new InfluxDriver();
        await driver.init(CONFIG, fake.host);

        expect(await driver.choices('measurement', {})).toEqual([
            { value: 'power', label: 'power' },
            { value: 'solar', label: 'solar' },
        ]);
        expect(await driver.choices('field', { measurement: 'solar' })).toEqual([
            { value: 'yield', label: 'yield', detail: 'float' },
            { value: 'status', label: 'status', detail: 'string' },
        ]);
        await expect(driver.choices('field', {})).rejects.toThrow('choose a measurement first');
        expect((await driver.describeSource({ measurement: 'solar', field: 'yield' })).gives).toEqual({ kind: 'number' });
        expect((await driver.describeSource({ measurement: 'solar', field: 'status' })).gives).toEqual({ kind: 'text' });
        expect((await driver.describeSource({ measurement: 'solar', field: 'yield', period: '24h' })).gives).toEqual({ kind: 'history' });
        expect(await driver.test()).toEqual({ ok: true, detail: 'The database has 2 measurements.' });
    });

    it('lists a filter\'s tags, and of a tag\'s values those that go with the other filters', async () => {
        const fake = fakeHost('influx', CONFIG, {
            [`${BASE}&q=${encodeURIComponent('SHOW TAG KEYS FROM "climate"')}`]: { body: answer(['tagKey'], [['device'], ['room']]) },
            [`${BASE}&q=${encodeURIComponent(`SHOW TAG VALUES FROM "climate" WITH KEY = "room" where "device"::tag = '7'`).replaceAll("'", '%27')}`]: { body: answer(['key', 'value'], [['room', 'kitchen']]) },
        });
        const driver = new InfluxDriver();
        await driver.init(CONFIG, fake.host);
        const chosen = { measurement: 'climate', where: [{ tag: 'device', value: '7' }, { tag: 'room', value: 'attic' }, { tag: 'floor' }] };

        expect(await driver.choices('tag', chosen, ['where', 1, 'tag'])).toEqual([{ value: 'device', label: 'device' }, { value: 'room', label: 'room' }]);
        expect(await driver.choices('value', chosen, ['where', 1, 'value'])).toEqual([{ value: 'kitchen', label: 'kitchen' }]);
        expect(await driver.choices('value', { measurement: 'climate', where: [{}] }, ['where', 0, 'value'])).toEqual([]);
        await expect(driver.choices('tag', {}, ['where', 0, 'tag'])).rejects.toThrow('choose a measurement first');
    });

    it('a filter waits for its tag, and goes with its measurement', () => {
        const form = readForm(BUILT_IN_MANIFESTS.influx.sourceSchema);
        const value = { measurement: 'climate', field: 'temperature', where: [{ tag: 'room', value: 'kitchen' }] };

        expect(isFormComplete(form, value)).toBe(true);
        expect(isFormComplete(form, { ...value, where: [{ tag: 'room' }] })).toBe(false);
        expect(setField(form, value, 'measurement', 'solar')).not.toHaveProperty('where');
    });

    it('an error in words, from the test and from a description', async () => {
        const fake = fakeHost('influx', CONFIG, { [`${BASE}&q=`]: { body: JSON.stringify({ results: [{ statement_id: 0, error: 'database not found: home' }] }) } });
        const driver = new InfluxDriver();
        await driver.init(CONFIG, fake.host);

        expect(await driver.test()).toEqual({ ok: false, reason: 'database not found: home' });
        await expect(driver.describeSource({ measurement: 'solar', field: 'yield' })).rejects.toThrow('database not found: home');
    });
});

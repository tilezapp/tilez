import { describe, expect, it } from 'vitest';
import { AnnaDriver, parseAppliances } from '../src/anna.ts';
import { fakeHost, source } from './support/fake_host.ts';

// Runtime globals that are outside the ES2023 lib this package is checked against.
declare const btoa: (data: string) => string;

const APPLIANCES = `<?xml version="1.0" encoding="UTF-8"?>
<appliances>
  <appliance id='1'>
    <type>heater_central</type>
    <logs>
      <point_log id='a'><type>domestic_hot_water_temperature</type><period><measurement log_date='x'>55.29</measurement></period></point_log>
      <point_log id='b'><type>domestic_hot_water_state</type><period><measurement>off</measurement></period></point_log>
      <point_log id='c'><type>central_heating_state</type><period><measurement>off</measurement></period></point_log>
      <interval_log id='d'><type>gas_consumed</type><period><measurement>1.0</measurement></period></interval_log>
    </logs>
  </appliance>
  <appliance id='2'>
    <type>thermostat</type>
    <logs>
      <point_log id='e'><type>temperature</type><period><measurement>22.87</measurement></period></point_log>
      <point_log id='f'><type>thermostat</type><period><measurement>22.00</measurement></period></point_log>
    </logs>
  </appliance>
</appliances>`;

describe('Anna driver', () => {
    it('parses the appliances into thermostat and water heater readings', () => {
        expect(parseAppliances(APPLIANCES)).toEqual([
            // Its state from the heater's log (device-roles.md DR-5): not heating now.
            { tags: { device: 'thermostat' }, value: { mode: 'heat', temperature: 22.87, setpoint: 22, state: 'idle' } },
            { tags: { device: 'water_heater' }, value: { temperature: 55.29, state: false } },
        ]);
    });

    it('says a heat pump that can cool is in cool mode only in its cooling season, or while it cools (the owner, 2026-10-28)', () => {
        const heatPump = (logs: Record<string, string>) : string => `<appliances>
  <appliance id='1'><type>heater_central</type><logs>
    ${Object.entries(logs).map(([type, value], index) => `<point_log id='${index}'><type>${type}</type><period><measurement>${value}</measurement></period></point_log>`).join('\n    ')}
  </logs></appliance>
  <appliance id='2'><type>thermostat</type><logs>
    <point_log id='t'><type>thermostat</type><period><measurement>21.00</measurement></period></point_log>
  </logs></appliance>
</appliances>`;
        const thermostatOf = (logs: Record<string, string>) : unknown => parseAppliances(heatPump(logs)).find((reading) => reading.tags?.device === 'thermostat')?.value;

        // The cooling log last, and off: the legacy driver said cool.
        expect(thermostatOf({ central_heating_state: 'off', cooling_state: 'off' })).toMatchObject({ mode: 'heat', state: 'idle' });
        expect(thermostatOf({ central_heating_state: 'on', cooling_state: 'off' })).toMatchObject({ mode: 'heat', state: 'heating' });
        expect(thermostatOf({ central_heating_state: 'off', cooling_state: 'on' })).toMatchObject({ mode: 'cool', state: 'cooling' });
        expect(thermostatOf({ cooling_enabled: 'on', central_heating_state: 'off', cooling_state: 'off' })).toMatchObject({ mode: 'cool', state: 'idle' });
        expect(thermostatOf({ cooling_enabled: 'off', central_heating_state: 'off', cooling_state: 'off' })).toMatchObject({ mode: 'heat', state: 'idle' });
    });

    it('sends basic authentication and serves the warm water temperature', async () => {
        const fake = fakeHost('anna', { host: '10.0.0.3' }, { 'http://10.0.0.3/core/appliances': { body: APPLIANCES } });
        const driver = new AnnaDriver();
        await driver.init({ host: '10.0.0.3', username: 'smile', password: 'secret' }, fake.host);
        const warmWater = source('w', { tag: 'device', tagValue: 'water_heater', attribute: 'temperature' });
        driver.register(warmWater);
        await driver.refresh([warmWater]);

        expect(fake.calls[0]?.init?.headers).toEqual({ Authorization: `Basic ${btoa('smile:secret')}` });
        expect(await driver.read(warmWater)).toEqual([{ tags: { device: 'water_heater' }, value: 55.29 }]);
    });
});

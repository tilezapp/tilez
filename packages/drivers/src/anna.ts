import { PollingDriver, type Reading, type ReadingsShape, type SourceDescription, type ThermostatState } from '@tilez/driver-sdk';
import { parseXml, toArray, type XmlObject, type XmlValue } from '@tilez/util';

// Plugwise Anna thermostat (Smile), ported from the legacy `anna.js`. Reads `/core/appliances`
// (XML) and reports three readings, tagged `device: thermostat`, `water_heater` and `heatpump`. The
// thermostat read whole is a thermostat (device-roles.md DR-5): with its `state` from the heater's
// logs, and no modes (its presets are not modes).

// Not part of the ES2023 lib, but present in the Worker the drivers run in.
declare const btoa: (data: string) => string;

type Values = Record<string, unknown>;

function asObject(value: XmlValue | undefined) : XmlObject | undefined {
    return typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function asString(value: XmlValue | undefined) : string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A number where the text is one, the trimmed text otherwise; null for nothing. */
function parseValue(value: XmlValue | undefined) : number | string | null {
    if (typeof value !== 'string') {
        return null;
    }

    const trimmed = value.trim();
    if (trimmed === '') {
        return null;
    }

    const number = Number(trimmed);

    return Number.isFinite(number) ? number : trimmed;
}

export function parseAppliances(xml: string) : Reading[] {
    const parsed = parseXml(xml);
    const root = Object.values(parsed).map(asObject).find((node) => node !== undefined);
    const thermostat: Values = {};
    const waterHeater: Values = {};
    const heatpump: Values = {};
    let heating: boolean | undefined;
    let cooling: boolean | undefined;
    let coolingEnabled: boolean | undefined;

    for (const appliance of toArray(root?.appliance).map(asObject)) {
        // The appliance type decides where its logs go, so appliances without one are skipped.
        const applianceType = asString(appliance?.type);
        if (!applianceType) {
            continue;
        }

        // Only point logs; interval logs are history.
        for (const pointLog of toArray(asObject(appliance?.logs)?.point_log).map(asObject)) {
            const logType = asString(pointLog?.type);
            const period = asObject(pointLog?.period);
            if (!logType || !period) {
                continue;
            }

            for (const measurement of toArray(period.measurement)) {
                const value = parseValue(measurement);
                if (value === null) {
                    continue;
                }

                if (applianceType === 'thermostat') {
                    switch (logType) {
                        case 'thermostat':
                            thermostat.setpoint = value;
                            break;
                        case 'temperature':
                            thermostat.temperature = value;
                            break;
                        case 'illuminance':
                            thermostat.illuminance = value;
                            break;
                        case 'proximity_detection':
                            thermostat.presence = value;
                            break;
                    }
                }
                if (applianceType === 'heater_central') {
                    switch (logType) {
                        case 'domestic_hot_water_state':
                            waterHeater.state = value === 'on';
                            break;
                        case 'domestic_hot_water_comfort_mode':
                            waterHeater.hot_water_comfort_mode = value === 'on';
                            break;
                        case 'return_water_temperature':
                            heatpump.temperature_in = value;
                            break;
                        case 'flame_state':
                            heatpump.on = value === 'on';
                            break;
                        case 'domestic_hot_water_setpoint':
                            waterHeater.setpoint = value;
                            break;
                        case 'domestic_hot_water_temperature':
                            waterHeater.temperature = value;
                            break;
                        case 'boiler_temperature':
                            heatpump.temperature_out = value;
                            break;
                        case 'cooling_state':
                            cooling = value === 'on';
                            break;
                        case 'central_heating_state':
                            heating = value === 'on';
                            break;
                        case 'cooling_enabled':
                            coolingEnabled = value === 'on';
                            heatpump.cooling_enabled = coolingEnabled;
                            break;
                    }
                }
            }
        }
    }

    if (heating !== undefined || cooling !== undefined) {
        const state: ThermostatState = heating ? 'heating' : cooling ? 'cooling' : 'idle';
        thermostat.state = state;
        // Cool while a heat pump is in its cooling season (`cooling_enabled`), else while it cools; heat
        // otherwise. The legacy driver took the last of the two state logs there were, whatever their
        // values, so a heat pump that can cool always said cool (the owner, 2026-10-28).
        thermostat.mode = (coolingEnabled ?? cooling) ? 'cool' : 'heat';
    }

    const readings: Reading[] = [];
    if (Object.keys(thermostat).length > 0) {
        readings.push({ tags: { device: 'thermostat' }, value: thermostat });
    }
    if (Object.keys(waterHeater).length > 0) {
        readings.push({ tags: { device: 'water_heater' }, value: waterHeater });
    }
    if (Object.keys(heatpump).length > 0) {
        readings.push({ tags: { device: 'heatpump' }, value: heatpump });
    }

    return readings;
}

const UNITS: Readonly<Record<string, string>> = { temperature: '°C', setpoint: '°C', temperature_in: '°C', temperature_out: '°C', illuminance: 'lx' };

export class AnnaDriver extends PollingDriver {
    #baseUrl = '';
    #authorization: string | undefined;

    protected override _shape() : ReadingsShape {
        return { tag: 'device', tagLabels: { thermostat: 'Thermostat', water_heater: 'Water heater', heatpump: 'Heat pump' }, units: UNITS, roles: { thermostat: 'thermostat' } };
    }

    protected override _commands() : SourceDescription['commands'] {
        return [{ name: 'set_setpoint', label: 'Set the temperature', argument: { kind: 'number', unit: '°C', min: 4, max: 30, step: 0.5 } }];
    }

    async command(name: string, arg?: unknown) : Promise<boolean> {
        if (name !== 'set_setpoint' || (typeof arg !== 'number' && typeof arg !== 'string')) {
            return false;
        }

        await this.#send('/core/locations/thermostat', `<thermostat_functionality><setpoint>${arg}</setpoint></thermostat_functionality>`);

        return true;
    }

    protected override _configure(config: Readonly<Record<string, unknown>>) : void {
        if (typeof config.host !== 'string' || config.host === '') {
            throw new Error('anna: "host" is required');
        }

        const port = typeof config.port === 'number' && config.port !== 80 ? `:${config.port}` : '';
        this.#baseUrl = `http://${config.host}${port}`;
        const username = typeof config.username === 'string' ? config.username : '';
        const password = typeof config.password === 'string' ? config.password : '';
        this.#authorization = username || password ? `Basic ${btoa(`${username}:${password}`)}` : undefined;
    }

    protected override async _refresh() : Promise<void> {
        const response = await this.host.fetch(`${this.#baseUrl}/core/appliances`, {
            headers: this.#headers(),
            timeoutMs: 10_000,
        });
        if (!response.ok) {
            throw new Error(`/core/appliances answered ${response.status}`);
        }

        const readings = parseAppliances(await response.text());
        if (readings.length > 0) {
            this.setReadings(readings);
        }
    }

    async #send(path: string, body: string) : Promise<void> {
        const response = await this.host.fetch(`${this.#baseUrl}${path}`, {
            method: 'PUT',
            headers: { ...this.#headers(), 'Content-Type': 'application/xml' },
            body,
            timeoutMs: 10_000,
        });
        if (!response.ok) {
            throw new Error(`${path} answered ${response.status}`);
        }
    }

    #headers() : Record<string, string> {
        return this.#authorization ? { Authorization: this.#authorization } : {};
    }
}

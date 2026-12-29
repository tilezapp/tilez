import { PollingDriver, type Reading, type ReadingsShape } from '@tilez/driver-sdk';

// HomeWizard P1 meter, ported from the legacy `homewizardp1.js` (local API v1).
// Readings: `device: power` with the whole `/api/v1/data` object plus `power`, `energy` and
// `current`; `device: water` with `water_volume` from an external water meter, if there is one.

/** The units of the meter's values (local API v1), for the editor's choices. */
const UNITS: Readonly<Record<string, string>> = {
    power: 'W',
    energy: 'kWh',
    current: 'A',
    water_volume: 'm³',
    active_power_w: 'W',
    active_power_l1_w: 'W',
    active_power_l2_w: 'W',
    active_power_l3_w: 'W',
    active_voltage_l1_v: 'V',
    active_voltage_l2_v: 'V',
    active_voltage_l3_v: 'V',
    active_current_a: 'A',
    active_current_l1_a: 'A',
    active_current_l2_a: 'A',
    active_current_l3_a: 'A',
    total_power_import_kwh: 'kWh',
    total_power_import_t1_kwh: 'kWh',
    total_power_import_t2_kwh: 'kWh',
    total_power_export_kwh: 'kWh',
    total_power_export_t1_kwh: 'kWh',
    total_power_export_t2_kwh: 'kWh',
    total_gas_m3: 'm³',
    wifi_strength: '%',
};

export class HomeWizardP1Driver extends PollingDriver {
    #baseUrl = '';

    protected override _shape() : ReadingsShape {
        return { tag: 'device', tagLabels: { power: 'Electricity', water: 'Water' }, units: UNITS };
    }

    protected override _configure(config: Readonly<Record<string, unknown>>) : void {
        if (typeof config.host !== 'string' || config.host === '') {
            throw new Error('homewizard p1: "host" is required');
        }

        const port = typeof config.port === 'number' && config.port !== 80 ? `:${config.port}` : '';
        this.#baseUrl = `http://${config.host}${port}`;
    }

    protected override async _refresh() : Promise<void> {
        const response = await this.host.fetch(`${this.#baseUrl}/api/v1/data`, { timeoutMs: 5_000 });
        if (!response.ok) {
            throw new Error(`/api/v1/data answered ${response.status}`);
        }

        const data = (await response.json()) as Record<string, unknown>;
        // The legacy driver failed on a meter without external devices; this one reports no water.
        const external = Array.isArray(data.external) ? (data.external as Record<string, unknown>[]) : [];
        const water: Reading = {
            tags: { device: 'water' },
            value: { water_volume: external.find((item) => item.type === 'water_meter')?.value },
        };
        const power: Reading = {
            tags: { device: 'power' },
            value: {
                ...data,
                power: data.active_power_w,
                energy: data.total_power_import_kwh,
                current: data.active_current_a,
            },
        };

        // Same order as the legacy driver: a source without a tag takes the last reading.
        this.setReadings([water, power]);
    }
}

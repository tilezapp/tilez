import { PollingDriver, type ReadingsShape } from '@tilez/driver-sdk';

// AirGradient sensor (airgradient-driver.md): polls `/measures/current` and gives what it answers as
// one reading, as the HomeWizard P1 driver does: the sensor's own fields, plus `co2`, `pm1`,
// `pm25`, `pm10`, `tvoc`, `nox`, `temperature` and `humidity` under plain names, and `tvoc_ppb`
// from the raw TVOC signal. No averages or trends: each poll's values as they are.

/** The units of the sensor's values, for the editor's choices. */
const UNITS: Readonly<Record<string, string>> = {
    co2: 'ppm',
    pm1: 'µg/m³',
    pm25: 'µg/m³',
    pm10: 'µg/m³',
    tvoc_ppb: 'ppb',
    temperature: '°C',
    humidity: '%',
    rco2: 'ppm',
    pm01: 'µg/m³',
    pm02: 'µg/m³',
    pm02Compensated: 'µg/m³',
    atmp: '°C',
    atmpCompensated: '°C',
    rhum: '%',
    rhumCompensated: '%',
    wifi: 'dBm',
};

function asNumber(value: unknown) : number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The legacy conversion of the raw TVOC signal to ppb, as it was. */
export function tvocRawToPpb(raw: number) : number {
    const inverted = 32768 - raw;

    if (inverted <= 0) {
        return 0;
    }

    const ppb = Math.pow(inverted, Math.E) / 600_000 + 300;

    return Number.isFinite(ppb) ? ppb : 0;
}

export class AirGradientDriver extends PollingDriver {
    #url = '';

    protected override _shape() : ReadingsShape {
        return { units: UNITS };
    }

    protected override _configure(config: Readonly<Record<string, unknown>>) : void {
        if (typeof config.host !== 'string' || config.host === '') {
            throw new Error('airgradient: "host" is required');
        }

        this.#url = `http://${config.host}/measures/current`;
    }

    protected override async _refresh() : Promise<void> {
        const response = await this.host.fetch(this.#url, { timeoutMs: 10_000 });

        if (!response.ok) {
            throw new Error(`/measures/current answered ${response.status}`);
        }

        const data = (await response.json()) as Record<string, unknown>;
        const tvocRaw = asNumber(data.tvocRaw);

        this.setReadings([
            {
                value: {
                    ...data,
                    co2: asNumber(data.rco2),
                    pm1: asNumber(data.pm01),
                    pm25: asNumber(data.pm02Compensated) ?? asNumber(data.pm02),
                    pm10: asNumber(data.pm10),
                    tvoc: asNumber(data.tvocIndex),
                    nox: asNumber(data.noxIndex),
                    temperature: asNumber(data.atmpCompensated) ?? asNumber(data.atmp),
                    humidity: asNumber(data.rhumCompensated) ?? asNumber(data.rhum),
                    tvoc_ppb: tvocRaw === undefined ? undefined : tvocRawToPpb(tvocRaw),
                },
            },
        ]);
    }
}

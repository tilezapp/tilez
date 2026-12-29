import { numbersOf, WebserverDriver } from './webserver.ts';

// The Ambient Weather driver (docs/specs/data-logging.md DL-15): what an Ambient Weather station's
// "Customized" upload pushes to a Tilez Hub (a GET with its readings in US units: tempf,
// windspeedmph, baromrelin, dailyrainin, …), on the Webserver driver. Every field is kept as it
// came, and the metric value of each in US units, and the dew point in both, are added, to a tenth,
// so that everything is kept in both (the owner, 2026-11-14). Ecowitt's upload has the same field names.

const round1 = (value: number) : number => Math.round(value * 10) / 10;
const fToC = (value: number) : number => ((value - 32) * 5) / 9;

/** A field in US units, and the metric field it gives (named as Ambient Weather names its own). */
const METRIC: readonly [from: string, to: string, convert: (value: number) => number][] = [
    ['tempf', 'tempc', fToC],
    ['tempinf', 'tempinc', fToC],
    ['baromrelin', 'baromrelhpa', (value) => value * 33.8639],
    ['baromabsin', 'baromabshpa', (value) => value * 33.8639],
    ['windspeedmph', 'windspeedkph', (value) => value * 1.60934],
    ['windgustmph', 'windgustkph', (value) => value * 1.60934],
    ['maxdailygust', 'maxdailygustkph', (value) => value * 1.60934],
    ['hourlyrainin', 'hourlyrainmm', (value) => value * 25.4],
    ['eventrainin', 'eventrainmm', (value) => value * 25.4],
    ['dailyrainin', 'dailyrainmm', (value) => value * 25.4],
    ['weeklyrainin', 'weeklyrainmm', (value) => value * 25.4],
    ['monthlyrainin', 'monthlyrainmm', (value) => value * 25.4],
    ['totalrainin', 'totalrainmm', (value) => value * 25.4],
];

/** The dew point in °C, from the temperature in °C and the relative humidity (the Magnus formula). */
function dewPointOf(tempC: number, humidity: number) : number {
    const gamma = Math.log(humidity / 100) + (17.625 * tempC) / (243.04 + tempC);

    return (243.04 * gamma) / (17.625 - gamma);
}

/**
 * A push's numbers with the metric value of each field in US units, and the dew point in °C and °F,
 * each to a tenth. Fields it does not know are left as they are.
 */
export function withWeatherFields(numbers: Readonly<Record<string, number>>) : Record<string, number> {
    const all: Record<string, number> = { ...numbers };

    for (const [from, to, convert] of METRIC) {
        const value = numbers[from];

        if (value !== undefined && all[to] === undefined) {
            all[to] = round1(convert(value));
        }
    }

    const tempC = all.tempc;
    const humidity = numbers.humidity;

    if (tempC !== undefined && humidity !== undefined && humidity > 0 && humidity <= 100) {
        const dewPointC = round1(dewPointOf(tempC, humidity));

        all.dewpointc ??= dewPointC;
        all.dewpointf ??= round1((dewPointC * 9) / 5 + 32);
    }

    return all;
}

/** What a station's fields are called and measured in, in the order they are listed: each metric one before its US one. */
export const AMBIENT_FIELDS: Readonly<Record<string, { name: string; unit?: string }>> = {
    tempc: { name: 'Outdoor temperature', unit: '°C' },
    tempf: { name: 'Outdoor temperature (°F)', unit: '°F' },
    tempinc: { name: 'Indoor temperature', unit: '°C' },
    tempinf: { name: 'Indoor temperature (°F)', unit: '°F' },
    humidity: { name: 'Outdoor humidity', unit: '%' },
    humidityin: { name: 'Indoor humidity', unit: '%' },
    dewpointc: { name: 'Dew point', unit: '°C' },
    dewpointf: { name: 'Dew point (°F)', unit: '°F' },
    baromrelhpa: { name: 'Relative pressure', unit: 'hPa' },
    baromrelin: { name: 'Relative pressure (inHg)', unit: 'inHg' },
    baromabshpa: { name: 'Absolute pressure', unit: 'hPa' },
    baromabsin: { name: 'Absolute pressure (inHg)', unit: 'inHg' },
    windspeedkph: { name: 'Wind speed', unit: 'km/h' },
    windspeedmph: { name: 'Wind speed (mph)', unit: 'mph' },
    windgustkph: { name: 'Wind gust', unit: 'km/h' },
    windgustmph: { name: 'Wind gust (mph)', unit: 'mph' },
    maxdailygustkph: { name: 'Highest gust today', unit: 'km/h' },
    maxdailygust: { name: 'Highest gust today (mph)', unit: 'mph' },
    winddir: { name: 'Wind direction', unit: '°' },
    hourlyrainmm: { name: 'Rain rate', unit: 'mm/h' },
    hourlyrainin: { name: 'Rain rate (in/h)', unit: 'in/h' },
    eventrainmm: { name: 'Rain this event', unit: 'mm' },
    eventrainin: { name: 'Rain this event (in)', unit: 'in' },
    dailyrainmm: { name: 'Rain today', unit: 'mm' },
    dailyrainin: { name: 'Rain today (in)', unit: 'in' },
    weeklyrainmm: { name: 'Rain this week', unit: 'mm' },
    weeklyrainin: { name: 'Rain this week (in)', unit: 'in' },
    monthlyrainmm: { name: 'Rain this month', unit: 'mm' },
    monthlyrainin: { name: 'Rain this month (in)', unit: 'in' },
    totalrainmm: { name: 'Rain in total', unit: 'mm' },
    totalrainin: { name: 'Rain in total (in)', unit: 'in' },
    solarradiation: { name: 'Solar radiation', unit: 'W/m²' },
    uv: { name: 'UV index' },
    battout: { name: 'Outdoor sensor battery' },
};

const KNOWN = Object.keys(AMBIENT_FIELDS);

/** Fields as a station's are listed, then the others as they came. */
export function inFieldOrder(fields: readonly string[]) : string[] {
    const rank = (field: string) : number => (KNOWN.includes(field) ? KNOWN.indexOf(field) : KNOWN.length);

    return fields.map((field, index) => ({ field, index })).sort((one, other) => rank(one.field) - rank(other.field) || one.index - other.index).map(({ field }) => field);
}

export class AmbientWeatherDriver extends WebserverDriver {
    protected override _interpret(fields: Readonly<Record<string, string>>) : Record<string, number> {
        return withWeatherFields(numbersOf(fields));
    }

    protected override _describe(field: string) : { name: string; unit?: string } | undefined {
        return AMBIENT_FIELDS[field];
    }

    protected override _knownFields() : string[] {
        return KNOWN;
    }

    protected override _inOrder(fields: string[]) : string[] {
        return inFieldOrder(fields);
    }
}

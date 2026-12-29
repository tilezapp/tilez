import { formatDatePattern, formatNumber } from '@tilez/util';

// The values a text field offers to pick (number-fields.md NF-4, NF-6; issue #44): a list the app
// knows by name, or the values a schema gives itself (`"x-suggest"`). "Other…" still takes one of
// one's own (NF-5).

export interface Suggestion {
    readonly value: string;
    readonly label: string;
    /** Small print under the name, where one is needed. */
    readonly detail?: string;
}

const UNITS = ['°C', '°F', '%', 'W', 'kW', 'kWh', 'Wh', 'V', 'A', 'Hz', 'lx', 'ppm', 'µg/m³', 'hPa', 'mm', 'km/h', 'm/s', '€/kWh', '€', 'L', 'm³'];

const NUMBER_FORMATS = ['0', '0.0', '0.00', '0.#', '#,##0', '#,##0.0'];

// Unicode date patterns (clock-tile.md CL-4): the commonest ways round, for a date and for a time.
const DATE_FORMATS = ['EEEE d MMMM', 'EEE d MMM', 'EEEE d MMMM yyyy', 'd MMMM yyyy', 'dd/MM/yyyy', 'dd-MM-yyyy', 'dd.MM.yyyy', 'yyyy-MM-dd', 'MM/dd/yyyy', 'EEEE, MMMM d', 'EEEE'];

const TIME_FORMATS = ['HH:mm', 'HH:mm:ss', 'H:mm', 'h:mm a', 'h:mm:ss a'];

/** A number format's example: what 1234.5 or 21.38 looks like in it. */
const exampleOf = (format: string) : string => {
    const shown = format.includes(',') ? 1234.5 : 21.38;

    return `${formatNumber(shown, format)}${format === '0.#' ? `, ${formatNumber(21, format)}` : ''}`;
};

/** The device's time zones, where it can list them. */
function timeZones() : string[] {
    try {
        return Intl.supportedValuesOf('timeZone');
    } catch {
        // Not every engine lists them: a few of the commonest, and Other… for the rest.
        return ['UTC', 'Europe/Amsterdam', 'Europe/Brussels', 'Europe/Berlin', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles'];
    }
}

/** The values a field's `"x-suggest"` names, or none when it names nothing known; a list's values may have names (`"x-labels"`). */
export function suggestionsFor(list: unknown, labels?: unknown) : Suggestion[] | undefined {
    if (Array.isArray(list)) {
        const named = typeof labels === 'object' && labels !== null ? (labels as Readonly<Record<string, unknown>>) : {};

        return list.filter((value): value is string => typeof value === 'string').map((value) => ({ value, label: typeof named[value] === 'string' ? named[value] : value }));
    }

    switch (list) {
        case 'unit':
            return UNITS.map((value) => ({ value, label: value }));

        case 'number-format':
            return NUMBER_FORMATS.map((value) => ({ value, label: exampleOf(value) }));

        case 'date-format':
        case 'time-format':
            // Each is named by what it gives now, in the device's language and time zone; its code is typed under Other….
            return (list === 'date-format' ? DATE_FORMATS : TIME_FORMATS).map((value) => ({ value, label: formatDatePattern(Date.now(), value) }));

        case 'time-zone':
            return timeZones().map((value) => ({ value, label: value.replaceAll('_', ' ') }));

        default:
            return undefined;
    }
}

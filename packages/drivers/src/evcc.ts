import {
    describeValue,
    kindOfValue,
    type Choice,
    type CommandArgument,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type HostResponse,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
    type ValueKind,
} from '@tilez/driver-sdk';

// EVCC (evcc.io) through its REST API (docs/specs/evcc-driver.md).
//
// - A source reads either a value of the state (`part`, and `value` in it) or a tariff (`tariff`,
//   and what to `read` of it). One `GET /api/state` per refresh answers every state source; each
//   tariff is fetched at most once a minute, and what a source reads of it is worked out at each
//   refresh (the price now moves on at the slot's end).
// - A part is a place in the state: `site` for the state's own values, else its keys joined by `/`,
//   a list's item by its `name` (`loadpoints/@db:34`), so that a loadpoint stays the same one when
//   the list's order changes. A value is a key in the part, or an item of a list of numbers
//   (`chargeCurrents/0`).
// - Commands are those of the source's part (a loadpoint's, a vehicle's, the site's), each a POST
//   with its argument in the path, checked before it is sent. After one, the state is read again.
//   The instance's version decides some: the modes (renamed in 0.316) and the commands it has.
// - With a `password`, the driver logs in when EVCC answers 401, and keeps the `auth` cookie.

type Json = Record<string, unknown>;

const REQUEST_TIMEOUT_MS = 10_000;
/** Prices come in 15 minute slots and change a few times a day: fetched at most this often. */
export const TARIFF_MAX_AGE_MS = 60_000;
/** The part for the state's own values (`homePower`, `tariffGrid`, …). */
export const SITE = 'site';

function isRecord(value: unknown) : value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isScalar = (value: unknown) : boolean => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const optionalString = (value: unknown) : string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

// ---- Places in the state -------------------------------------------------------------------

/** A path segment as JSON Pointer escapes it: `~` and `/`. */
const escape = (segment: string) : string => segment.replace(/~/g, '~0').replace(/\//g, '~1');
const unescape = (segment: string) : string => segment.replace(/~1/g, '/').replace(/~0/g, '~');

function segmentsOf(path: string) : string[] {
    return path === SITE || path === '' ? [] : path.split('/').map(unescape);
}

/** The node at `segments`: an object's key, a list's item by `@name` or by index. */
function nodeAt(root: unknown, segments: readonly string[]) : unknown {
    let node = root;
    for (const segment of segments) {
        if (Array.isArray(node)) {
            node = segment.startsWith('@')
                ? node.find((item) => isRecord(item) && item.name === segment.slice(1))
                : /^\d+$/.test(segment) ? node[Number(segment)] : undefined;
        } else if (isRecord(node) && Object.hasOwn(node, segment)) {
            node = node[segment];
        } else {
            return undefined;
        }
    }

    return node;
}

/** A list's item as a segment: by its name where it has one. */
function itemSegment(item: unknown, index: number) : string {
    return isRecord(item) && typeof item.name === 'string' && item.name !== '' ? `@${item.name}` : String(index);
}

/** A part's values: its numbers, texts and booleans, and the items of its lists of numbers. */
function valuesOf(part: Json) : [string, unknown][] {
    const values: [string, unknown][] = [];
    for (const [key, value] of Object.entries(part)) {
        if (isScalar(value)) {
            values.push([escape(key), value]);
        } else if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'number')) {
            value.forEach((item, index) => values.push([`${escape(key)}/${index}`, item]));
        }
    }

    return values;
}

/** What the editor calls the state's usual places (EV-7). */
const NAMES: Readonly<Record<string, string>> = {
    grid: 'Grid',
    pv: 'PV',
    battery: 'Battery',
    loadpoints: 'Loadpoint',
    vehicles: 'Vehicle',
    statistics: 'Statistics',
    aux: 'Aux meter',
    ext: 'Ext meter',
    circuits: 'Circuit',
};
/** The usual places first, in this order; the rest after them, as the state has them. */
const ORDER = ['', 'grid', 'pv', 'battery', 'loadpoints', 'vehicles', 'statistics'];

const words = (key: string) : string => {
    const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');

    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

export interface Part {
    /** As a source names it: `site`, `grid`, `loadpoints/@db:34`. */
    readonly path: string;
    readonly label: string;
    readonly node: Json;
}

/** Every object of the state that has values of its own, at any depth (EV-5), the usual ones first. */
export function partsOf(state: Json) : Part[] {
    const parts: Part[] = [];
    const visit = (node: Json, segments: string[], label: string, depth: number) : void => {
        if (valuesOf(node).length > 0) {
            parts.push({ path: segments.length === 0 ? SITE : segments.map(escape).join('/'), label, node });
        }
        if (depth > 6) {
            return;
        }

        for (const [key, value] of Object.entries(node)) {
            const name = segments.length === 0 ? (NAMES[key] ?? words(key)) : `${label} · ${words(key)}`;
            if (isRecord(value)) {
                // A map of named objects (vehicles by name, statistics by period): each its own part.
                const children = Object.entries(value);
                if (segments.length === 0 && valuesOf(value).length === 0 && children.length > 0 && children.every(([, child]) => isRecord(child))) {
                    for (const [childKey, child] of children) {
                        const title = optionalString((child as Json).title) ?? words(childKey);
                        visit(child as Json, [key, childKey], `${name} ${title}`, depth + 2);
                    }
                } else {
                    visit(value, [...segments, key], name, depth + 1);
                }
            } else if (Array.isArray(value)) {
                value.forEach((item, index) => {
                    if (isRecord(item)) {
                        const title = optionalString(item.title) ?? optionalString(item.name) ?? String(index + 1);
                        visit(item, [...segments, key, itemSegment(item, index)], `${name} ${title}`, depth + 1);
                    }
                });
            }
        }
    };
    visit(state, [], 'Site', 0);

    const rank = (part: Part) : number => {
        const first = part.path === SITE ? '' : (segmentsOf(part.path)[0] ?? '');
        const index = ORDER.indexOf(first);

        return index < 0 ? ORDER.length : index;
    };

    return parts.map((part, index) => ({ part, index })).sort((a, b) => rank(a.part) - rank(b.part) || a.index - b.index).map(({ part }) => part);
}

// ---- Units and kinds --------------------------------------------------------------------------

/** The unit of a value by its name (EV-7); `currency` is the instance's (`EUR`). Undefined where not sure. */
export function unitOf(valuePath: string, currency: string) : string | undefined {
    const name = unescape(valuePath.split('/')[0] ?? '');
    if (/^(tariffGrid|tariffFeedIn|tariffPriceHome|tariffPriceLoadpoints|smartCostLimit|smartFeedInPriorityLimit|sessionPricePerKWh|avgPrice|batteryGridChargeLimit|batteryGridDischargeLimit)$/.test(name)) {
        return `${currency}/kWh`;
    }
    if (name === 'sessionPrice') {
        return currency;
    }
    if (/co2/i.test(name)) {
        return 'g/kWh';
    }
    if (/soc$/i.test(name) || name === 'batteryBoostLimit') {
        return '%';
    }
    if (/(power|powers|threshold)$/i.test(name) || name === 'gridExportLimit') {
        return 'W';
    }
    if (/currents?$/i.test(name)) {
        return 'A';
    }
    if (/voltages?$/i.test(name)) {
        return 'V';
    }
    if (name === 'chargedEnergy' || name === 'sessionEnergy') {
        return 'Wh';
    }
    if (/^(energy|pvEnergy|chargeTotalImport|chargedKWh|limitEnergy|planEnergy|capacity)$/.test(name)) {
        return 'kWh';
    }
    if (/(duration|delay|remaining)$/i.test(name)) {
        return 's';
    }
    if (name === 'vehicleRange' || name === 'vehicleOdometer') {
        return 'km';
    }

    return undefined;
}

const currencyOf = (state: Json | undefined) : string => optionalString(state?.currency) ?? 'EUR';

// ---- Tariffs ------------------------------------------------------------------------------------

export const TARIFFS = ['grid', 'feedin', 'planner', 'co2', 'solar'] as const;
export type TariffType = (typeof TARIFFS)[number];

const TARIFF_LABELS: Readonly<Record<TariffType, string>> = {
    grid: 'Buying from the grid',
    feedin: 'Feeding in',
    planner: 'The planner\'s',
    co2: 'CO₂ of the grid',
    solar: 'Solar forecast',
};

export type TariffRead = 'rates' | 'current' | 'next' | 'lowest' | 'highest' | 'average';
const READS: readonly TariffRead[] = ['rates', 'current', 'next', 'lowest', 'highest', 'average'];

export interface Rate {
    readonly start: number;
    readonly end: number;
    readonly value: number;
}

/** `{"rates": [{"start", "end", "value"}]}`, in time order, without what cannot be read. */
export function parseRates(answer: unknown) : Rate[] {
    const rates: Rate[] = [];
    for (const item of isRecord(answer) && Array.isArray(answer.rates) ? answer.rates : []) {
        if (!isRecord(item)) {
            continue;
        }
        const start = typeof item.start === 'string' ? Date.parse(item.start) : Number.NaN;
        const end = typeof item.end === 'string' ? Date.parse(item.end) : Number.NaN;
        const value = typeof item.value === 'number' ? item.value : Number.NaN;
        if ([start, end, value].every(Number.isFinite) && end > start) {
            rates.push({ start, end, value });
        }
    }

    return rates.sort((a, b) => a.start - b.start);
}

/** What a tariff source reads of its rates at `now` (EV-10). */
export function tariffReadings(rates: readonly Rate[], read: TariffRead, now: number) : Reading[] {
    const coming = rates.filter((rate) => rate.end > now);
    const pick = (better: (a: Rate, b: Rate) => boolean) : Reading[] => {
        const best = coming.reduce<Rate | undefined>((found, rate) => (found === undefined || better(rate, found) ? rate : found), undefined);

        return best ? [{ time: best.start, value: best.value }] : [];
    };

    switch (read) {
        case 'rates': {
            const last = coming.at(-1);

            return last ? [...coming.map((rate) => ({ time: rate.start, value: rate.value })), { time: last.end, value: last.value }] : [];
        }
        case 'current': {
            const rate = coming.find((each) => each.start <= now);

            return rate ? [{ time: rate.start, value: rate.value }] : [];
        }
        case 'next': {
            const rate = coming.find((each) => each.start > now);

            return rate ? [{ time: rate.start, value: rate.value }] : [];
        }
        case 'lowest':
            return pick((a, b) => a.value < b.value);
        case 'highest':
            return pick((a, b) => a.value > b.value);
        case 'average': {
            // By time: a slot counts for how long it lasts from now on.
            let weighted = 0;
            let total = 0;
            for (const rate of coming) {
                const length = rate.end - Math.max(rate.start, now);
                weighted += rate.value * length;
                total += length;
            }

            return total > 0 ? [{ value: weighted / total }] : [];
        }
    }
}

function tariffUnit(type: TariffType, currency: string) : string {
    return type === 'co2' ? 'g/kWh' : type === 'solar' ? 'W' : `${currency}/kWh`;
}

const tariffOf = (source: SourceOptions) : TariffType | undefined => {
    const tariff = source.tariff;

    return typeof tariff === 'string' && (TARIFFS as readonly string[]).includes(tariff) ? (tariff as TariffType) : undefined;
};
const readOf = (source: SourceOptions) : TariffRead => (READS as readonly unknown[]).includes(source.read) ? (source.read as TariffRead) : 'rates';

// ---- Commands -----------------------------------------------------------------------------------

/**
 * Whether the instance has the modes of 0.316 (`off`, `smart`, `now`, with "always charge" apart):
 * its loadpoints say `alwaysCharge`, as EVCC advises integrations to tell; without loadpoints, its
 * version.
 */
export function hasSmartMode(state: Json | undefined) : boolean {
    const loadpoints = Array.isArray(state?.loadpoints) ? state.loadpoints : [];
    if (loadpoints.length > 0) {
        return loadpoints.some((loadpoint) => isRecord(loadpoint) && Object.hasOwn(loadpoint, 'alwaysCharge'));
    }

    const [major, minor] = (optionalString(state?.version) ?? '').split('.').map(Number);

    return major !== undefined && minor !== undefined && (major > 0 || minor >= 316);
}

/** EVCC's modes as its app names them for a charger, from 0.316 (EV-13). */
const MODES: CommandArgument = {
    kind: 'text',
    values: [
        { value: 'off', label: 'Off' },
        { value: 'smart', label: 'Smart' },
        { value: 'now', label: 'Fast' },
    ],
};
/** The modes before 0.316, which refuses `smart` (EVCC 0.315, 2026-10-22). */
const SOLAR_MODES: CommandArgument = {
    kind: 'text',
    values: [
        { value: 'off', label: 'Off' },
        { value: 'now', label: 'Fast' },
        { value: 'minpv', label: 'Min + Solar' },
        { value: 'pv', label: 'Solar' },
    ],
};
/** The names before 0.316, which later versions still take: `pv` is `smart`, `minpv` `smart` with always charge on. */
const OLD_MODES: readonly string[] = ['pv', 'minpv'];
const modesOf = (state: Json | undefined) : CommandArgument => (hasSmartMode(state) ? MODES : SOLAR_MODES);
const oldModesOf = (state: Json | undefined) : readonly string[] => (hasSmartMode(state) ? OLD_MODES : []);

const ON_OFF: CommandArgument = { kind: 'text', values: [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }] };
const PERCENT: CommandArgument = { kind: 'number', unit: '%', min: 0, max: 100 };

interface CommandSpec {
    readonly name: string;
    readonly label: string;
    /** After the part's own path: `mode`, `enable/threshold`. */
    readonly endpoint: string;
    readonly argument?: CommandArgument | ((state: Json | undefined) => CommandArgument);
    /** Values taken besides the argument's, sent as they are and not offered: older names that still work. */
    readonly alsoTakes?: (state: Json | undefined) => readonly string[];
    /** DELETE instead of POST: a limit removed. */
    readonly remove?: boolean;
    /** The state's value this sets: a boolean one also takes `on` and `off` (EV-16). */
    readonly sets?: string;
    /** Offered only where this holds: the instance's version has the command. */
    readonly when?: (state: Json, node: unknown) => boolean;
}

/** The part says this value: the instance's version has what sets it. */
const has = (key: string) => (_state: Json, node: unknown) : boolean => isRecord(node) && Object.hasOwn(node, key);
const since316 = (state: Json) : boolean => hasSmartMode(state);

const LOADPOINT_COMMANDS: readonly CommandSpec[] = [
    { name: 'mode', label: 'Charge mode', endpoint: 'mode', argument: modesOf, alsoTakes: oldModesOf, sets: 'mode' },
    {
        name: 'alwayscharge',
        label: 'Always charge',
        endpoint: 'alwayscharge',
        argument: { kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }, { value: 'once', label: 'This session' }] },
        sets: 'alwaysCharge',
        when: has('alwaysCharge'),
    },
    { name: 'limitsoc', label: 'Charge limit', endpoint: 'limitsoc', argument: PERCENT, sets: 'limitSoc' },
    { name: 'limitenergy', label: 'Energy limit', endpoint: 'limitenergy', argument: { kind: 'number', unit: 'kWh', min: 0 }, sets: 'limitEnergy' },
    {
        name: 'phases',
        label: 'Phases',
        endpoint: 'phases',
        argument: { kind: 'number', values: [{ value: 0, label: 'Automatic' }, { value: 1, label: 'One phase' }, { value: 3, label: 'Three phases' }] },
        sets: 'phasesConfigured',
    },
    { name: 'mincurrent', label: 'Minimum current', endpoint: 'mincurrent', argument: { kind: 'number', unit: 'A', min: 0 }, sets: 'minCurrent' },
    { name: 'maxcurrent', label: 'Maximum current', endpoint: 'maxcurrent', argument: { kind: 'number', unit: 'A', min: 0 }, sets: 'maxCurrent' },
    { name: 'priority', label: 'Priority', endpoint: 'priority', argument: { kind: 'number', min: 0 }, sets: 'priority' },
    { name: 'batteryboost', label: 'Battery boost', endpoint: 'batteryboost', argument: ON_OFF, sets: 'batteryBoost' },
    { name: 'batteryboostlimit', label: 'Battery boost down to', endpoint: 'batteryboostlimit', argument: PERCENT, sets: 'batteryBoostLimit', when: has('batteryBoostLimit') },
    // EVCC: "usually 0 to 1"; 1 waits for a full surplus, 0 starts once nothing is drawn from the grid.
    { name: 'solarshare', label: 'Smart: solar share', endpoint: 'solarshare', argument: { kind: 'number', min: 0, max: 1 }, sets: 'solarShare', when: has('solarShare') },
    { name: 'smartcostlimit', label: 'Price limit for smart charging', endpoint: 'smartcostlimit', argument: (state) => ({ kind: 'number', unit: `${currencyOf(state)}/kWh` }), sets: 'smartCostLimit' },
    { name: 'removesmartcostlimit', label: 'No price limit for smart charging', endpoint: 'smartcostlimit', remove: true },
    {
        name: 'smartfeedinprioritylimit',
        label: 'Feed-in price below which to charge first',
        endpoint: 'smartfeedinprioritylimit',
        argument: (state) => ({ kind: 'number', unit: `${currencyOf(state)}/kWh` }),
        sets: 'smartFeedInPriorityLimit',
        when: has('smartFeedInPriorityLimit'),
    },
    { name: 'removesmartfeedinprioritylimit', label: 'No feed-in price limit', endpoint: 'smartfeedinprioritylimit', remove: true, when: has('smartFeedInPriorityLimit') },
    { name: 'vehicle', label: 'Vehicle', endpoint: 'vehicle', argument: (state) => ({ kind: 'text', values: vehicleValues(state) }), sets: 'vehicleName' },
    { name: 'removevehicle', label: 'No vehicle', endpoint: 'vehicle', remove: true },
    { name: 'enablethreshold', label: 'Solar: start at', endpoint: 'enable/threshold', argument: { kind: 'number', unit: 'W' }, sets: 'enableThreshold' },
    { name: 'disablethreshold', label: 'Solar: stop at', endpoint: 'disable/threshold', argument: { kind: 'number', unit: 'W' }, sets: 'disableThreshold' },
    { name: 'enabledelay', label: 'Solar: start after', endpoint: 'enable/delay', argument: { kind: 'number', unit: 's', min: 0 }, sets: 'enableDelay' },
    { name: 'disabledelay', label: 'Solar: stop after', endpoint: 'disable/delay', argument: { kind: 'number', unit: 's', min: 0 }, sets: 'disableDelay' },
];

const VEHICLE_COMMANDS: readonly CommandSpec[] = [
    { name: 'mode', label: 'Charge mode', endpoint: 'mode', argument: modesOf, alsoTakes: oldModesOf, sets: 'mode' },
    { name: 'removemode', label: 'Charge mode: the loadpoint\'s', endpoint: 'mode', remove: true, when: since316 },
    { name: 'limitsoc', label: 'Charge limit', endpoint: 'limitsoc', argument: PERCENT, sets: 'limitSoc' },
    { name: 'minsoc', label: 'Minimum charge', endpoint: 'minsoc', argument: PERCENT, sets: 'minSoc' },
    // "Once is not supported for vehicles" (EVCC's documentation).
    { name: 'alwayscharge', label: 'Always charge', endpoint: 'alwayscharge', argument: { kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }] }, sets: 'alwaysCharge', when: since316 },
    { name: 'removealwayscharge', label: 'Always charge: the loadpoint\'s', endpoint: 'alwayscharge', remove: true, when: since316 },
];

const SITE_COMMANDS: readonly CommandSpec[] = [
    { name: 'buffersoc', label: 'Battery buffer', endpoint: 'buffersoc', argument: PERCENT, sets: 'bufferSoc' },
    { name: 'bufferstartsoc', label: 'Battery buffer start', endpoint: 'bufferstartsoc', argument: PERCENT, sets: 'bufferStartSoc' },
    { name: 'prioritysoc', label: 'Battery priority', endpoint: 'prioritysoc', argument: PERCENT, sets: 'prioritySoc' },
    { name: 'residualpower', label: 'Residual power', endpoint: 'residualpower', argument: { kind: 'number', unit: 'W' }, sets: 'residualPower' },
    { name: 'batterydischargecontrol', label: 'Battery discharge control', endpoint: 'batterydischargecontrol', argument: ON_OFF, sets: 'batteryDischargeControl' },
    { name: 'smartcostlimit', label: 'Price limit for smart charging, every loadpoint', endpoint: 'smartcostlimit', argument: (state) => ({ kind: 'number', unit: `${currencyOf(state)}/kWh` }), sets: 'smartCostLimit' },
    { name: 'removesmartcostlimit', label: 'No price limit for smart charging, every loadpoint', endpoint: 'smartcostlimit', remove: true },
    // 0 is no limit (EVCC's documentation).
    { name: 'gridexportlimit', label: 'Grid export limit', endpoint: 'gridexportlimit', argument: { kind: 'number', unit: 'W', min: 0 }, sets: 'gridExportLimit', when: has('gridExportLimit') },
];

function vehicleValues(state: Json | undefined) : { value: string; label: string }[] {
    const vehicles = isRecord(state?.vehicles) ? state.vehicles : {};

    return Object.entries(vehicles).map(([name, vehicle]) => ({ value: name, label: optionalString(isRecord(vehicle) ? vehicle.title : undefined) ?? name }));
}

/** Whose commands a part takes, and the API's path for it; none for a part that takes none. */
interface CommandTarget {
    readonly specs: readonly CommandSpec[];
    /** The API path before the command's endpoint, given the state: `loadpoints/1`, `vehicles/db:27`, ``. */
    readonly prefix: (state: Json) => string | undefined;
    /** The node the commands set values of. */
    readonly node: (state: Json) => unknown;
}

function commandTarget(partPath: string) : CommandTarget | undefined {
    if (partPath === SITE) {
        return { specs: SITE_COMMANDS, prefix: () => '', node: (state) => state };
    }

    const [area, item] = segmentsOf(partPath);
    if (area === 'loadpoints' && item !== undefined) {
        return {
            specs: LOADPOINT_COMMANDS,
            // EVCC numbers loadpoints from 1, in the list's order now.
            prefix: (state) => {
                const loadpoints = Array.isArray(state.loadpoints) ? state.loadpoints : [];
                const index = item.startsWith('@') ? loadpoints.findIndex((each) => isRecord(each) && each.name === item.slice(1)) : Number(item);

                return index >= 0 && index < loadpoints.length ? `loadpoints/${index + 1}` : undefined;
            },
            node: (state) => nodeAt(state, ['loadpoints', item]),
        };
    }
    if (area === 'vehicles' && item !== undefined) {
        return { specs: VEHICLE_COMMANDS, prefix: () => `vehicles/${encodeURIComponent(item)}`, node: (state) => nodeAt(state, ['vehicles', item]) };
    }

    return undefined;
}

const argumentOf = (spec: CommandSpec, state: Json | undefined) : CommandArgument | undefined => (typeof spec.argument === 'function' ? spec.argument(state) : spec.argument);

/** The argument as the API's path takes it, or why it is refused (EV-17). */
export function checkArgument(argument: CommandArgument, value: unknown) : { ok: true; text: string } | { ok: false; reason: string } {
    if (argument.values) {
        const found = argument.values.find((each) => String(each.value) === String(value));

        return found ? { ok: true, text: String(found.value) } : { ok: false, reason: `takes ${argument.values.map((each) => String(each.value)).join(', ')}, not ${String(value)}` };
    }
    if (argument.kind === 'number') {
        const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
        if (!Number.isFinite(number)) {
            return { ok: false, reason: `takes a number, not ${String(value)}` };
        }
        if ((argument.min !== undefined && number < argument.min) || (argument.max !== undefined && number > argument.max)) {
            return { ok: false, reason: `takes a number from ${argument.min ?? '…'} to ${argument.max ?? '…'}, not ${number}` };
        }

        return { ok: true, text: String(number) };
    }

    const text = value === undefined || value === null ? '' : String(value);

    return text === '' ? { ok: false, reason: 'takes a text' } : { ok: true, text };
}

// ---- The driver ---------------------------------------------------------------------------------

class EvccError extends Error {}

export class EvccDriver implements Driver {
    #host!: Host;
    #base = '';
    #password: string | undefined;
    #cookie: string | undefined;
    #state: Json | undefined;
    #tariffs = new Map<TariffType, { at: number; rates: Rate[] }>();
    #sources: DataSource[] = [];

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const url = optionalString(config.url);
        if (!url || !/^https?:\/\//i.test(url)) {
            throw new Error('evcc: "url" is required (http:// or https://, such as http://192.168.1.30:7070)');
        }

        this.#host = host;
        this.#base = url.replace(/\/+$/, '').replace(/\/api$/i, '');
        this.#password = optionalString(config.password);
    }

    register(source: DataSource) : void {
        this.#sources.push(source);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const stateDue = due.filter((source) => tariffOf(source) === undefined);
        if (stateDue.length > 0) {
            try {
                await this.#readState();
                this.#notifyStateSources(stateDue);
            } catch (error) {
                for (const source of stateDue) {
                    this.#host.fail(source, messageOf(error));
                }
            }
        }

        const tariffsDue = new Map<TariffType, DataSource[]>();
        for (const source of due) {
            const tariff = tariffOf(source);
            if (tariff !== undefined) {
                tariffsDue.set(tariff, [...(tariffsDue.get(tariff) ?? []), source]);
            }
        }
        for (const [tariff, sources] of tariffsDue) {
            try {
                await this.#rates(tariff);
                // Worked out anew from the rates at each refresh: the price now moves on (EV-3).
                for (const source of sources) {
                    this.#host.notify(source);
                }
            } catch (error) {
                for (const source of sources) {
                    this.#host.fail(source, messageOf(error));
                }
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const tariff = tariffOf(source);
        if (tariff !== undefined) {
            const cached = this.#tariffs.get(tariff);

            return cached ? tariffReadings(cached.rates, readOf(source), Date.now()) : null;
        }

        if (!this.#state) {
            return null;
        }
        const found = this.#select(this.#state, source);

        return 'value' in found ? [{ value: found.value }] : null;
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const partPath = optionalString(source?.part);
        const target = partPath === undefined ? undefined : commandTarget(partPath);
        const state = this.#state ?? (await this.#readState());
        const known = target ? this.#specsOf(target, state) : [];
        let spec = known.find((each) => each.name === name);
        let argument = arg;
        // On and off for a boolean the source reads and a command sets (EV-16).
        if (!spec && (name === 'on' || name === 'off')) {
            spec = known.find((each) => each.sets !== undefined && each.sets === optionalString(source?.value) && argumentOf(each, state) === ON_OFF);
            argument = name === 'on' ? 'true' : 'false';
        }
        if (!spec || !target) {
            return false;
        }

        const prefix = target.prefix(state);
        if (prefix === undefined) {
            throw new EvccError(`EVCC has no ${partPath} now`);
        }

        let path = `/api/${prefix === '' ? '' : `${prefix}/`}${spec.endpoint}`;
        const expected = argumentOf(spec, state);
        if (spec.alsoTakes?.(state).includes(String(argument))) {
            // A tile made before EVCC renamed it (`pv`): sent as it is, EVCC still takes it.
            path += `/${encodeURIComponent(String(argument))}`;
        } else if (expected) {
            const checked = checkArgument(expected, argument);
            if (!checked.ok) {
                throw new EvccError(`${spec.label} ${checked.reason}`);
            }
            path += `/${encodeURIComponent(checked.text)}`;
        }

        await this.#request(spec.remove ? 'DELETE' : 'POST', path);
        // The tiles show the change at once (EV-18).
        try {
            await this.#readState();
            this.#notifyStateSources([]);
        } catch {
            // The next refresh reads it.
        }

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'part') {
            const state = await this.#readState();

            return partsOf(state).map((part) => {
                const values = valuesOf(part.node);
                const offers = [...new Set(values.map(([key, value]) => kindOfValue(value, unitOf(key, currencyOf(state)))?.kind).filter((kind): kind is ValueKind => kind !== undefined))];

                return { value: part.path, label: part.label, detail: `${values.length === 1 ? 'one value' : `${values.length} values`}`, offers: ['record', ...offers] };
            });
        }
        if (parameter === 'value') {
            const state = await this.#readState();
            const partPath = optionalString(chosen.part);
            if (partPath === undefined) {
                throw new Error('choose a part first');
            }
            const part = nodeAt(state, segmentsOf(partPath));
            if (!isRecord(part)) {
                throw new Error(`EVCC has no ${partPath} now`);
            }

            return valuesOf(part).map(([key, value]) => {
                const unit = unitOf(key, currencyOf(state));
                const gives = kindOfValue(value, unit);

                return { value: key, label: unescape(key), detail: describeValue(value, unit), ...(gives ? { gives } : {}) };
            });
        }
        if (parameter === 'tariff') {
            const currency = currencyOf(await this.#readState().catch(() => undefined));
            const found = await Promise.all(TARIFFS.map(async (tariff) => {
                try {
                    const rates = await this.#rates(tariff, true);
                    const unit = tariffUnit(tariff, currency);
                    const now = tariffReadings(rates, 'current', Date.now())[0]?.value;

                    return { value: tariff, label: TARIFF_LABELS[tariff], detail: now === undefined ? `${rates.length} slots` : `now ${describeValue(now, unit)}`, gives: { kind: 'history', unit } } satisfies Choice;
                } catch {
                    // Not configured on this instance (404 "tariff not available"): not offered (EV-9).
                    return undefined;
                }
            }));

            return found.filter((choice) => choice !== undefined);
        }

        return [];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const tariff = tariffOf(options);
        const state = await this.#readState();
        if (tariff !== undefined) {
            const unit = tariffUnit(tariff, currencyOf(state));

            return { gives: readOf(options) === 'rates' ? { kind: 'history', unit } : { kind: 'number', unit }, commands: [] };
        }

        const found = this.#select(state, { id: '', ...options });
        const value = optionalString(options.value);
        let gives: ValueInfo | undefined;
        if ('value' in found) {
            gives = value === undefined ? { kind: 'record' } : kindOfValue(found.value, unitOf(value, currencyOf(state)));
        }
        const partPath = optionalString(options.part);
        const target = partPath === undefined ? undefined : commandTarget(partPath);
        const commands: CommandInfo[] = target
            ? this.#specsOf(target, state).map((spec) => {
                const argument = argumentOf(spec, state);

                return { name: spec.name, label: spec.label, ...(argument ? { argument } : {}) };
            })
            : [];
        // A boolean that a command sets: on and off too, for a switch tile (EV-16).
        const toggles = target && value !== undefined && this.#specsOf(target, state).some((spec) => spec.sets === value && argumentOf(spec, state) === ON_OFF);
        if (toggles) {
            commands.unshift({ name: 'on', label: 'On' }, { name: 'off', label: 'Off' });
        }

        return { ...(gives ? { gives } : {}), commands };
    }

    async test() : Promise<TestResult> {
        try {
            const state = await this.#readState();
            const loadpoints = Array.isArray(state.loadpoints) ? state.loadpoints.length : 0;
            const vehicles = isRecord(state.vehicles) ? Object.keys(state.vehicles).length : 0;
            const count = (n: number, one: string, many: string) : string => (n === 1 ? `one ${one}` : `${n} ${many}`);
            const version = optionalString(state.version);

            return { ok: true, detail: `EVCC${version ? ` ${version}` : ''}: ${count(loadpoints, 'loadpoint', 'loadpoints')}, ${count(vehicles, 'vehicle', 'vehicles')}.` };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#sources = [];
    }

    /** The commands of a target the instance has, those with an argument the state can fill (a vehicle to choose). */
    #specsOf(target: CommandTarget, state: Json) : CommandSpec[] {
        const node = target.node(state);

        return target.specs.filter((spec) => {
            const argument = argumentOf(spec, state);

            return (spec.when?.(state, node) ?? true) && (!argument?.values || argument.values.length > 0);
        });
    }

    /** What a state source reads: its part's value, or the whole part as a record; or why not. */
    #select(state: Json, source: SourceOptions) : { value: unknown } | { reason: string } {
        const partPath = optionalString(source.part) ?? SITE;
        const part = nodeAt(state, segmentsOf(partPath));
        if (!isRecord(part)) {
            return { reason: `EVCC has no ${partPath} now` };
        }

        const value = optionalString(source.value);
        if (value === undefined) {
            return { value: Object.fromEntries(valuesOf(part).map(([key, each]) => [unescape(key), each])) };
        }
        const segments = value.split('/').map(unescape);
        const parent = nodeAt(part, segments.slice(0, -1));
        const last = segments.at(-1)!;
        if ((isRecord(parent) && Object.hasOwn(parent, last)) || (Array.isArray(parent) && /^\d+$/.test(last) && Number(last) < parent.length)) {
            return { value: nodeAt(part, segments) };
        }

        return { reason: `${partPath} has no value ${value}` };
    }

    /** Notifies every state source, and fails the due ones whose part or value is not there. */
    #notifyStateSources(due: readonly DataSource[]) : void {
        const state = this.#state;
        if (!state) {
            return;
        }

        for (const source of this.#sources) {
            if (tariffOf(source) !== undefined) {
                continue;
            }
            const found = this.#select(state, source);
            if ('value' in found) {
                this.#host.notify(source);
            } else if (due.includes(source)) {
                this.#host.fail(source, found.reason);
            }
        }
    }

    async #readState() : Promise<Json> {
        const answer = await this.#request('GET', '/api/state');
        // Before 0.111 the state came inside `result`.
        const state = isRecord(answer) && isRecord(answer.result) && answer.loadpoints === undefined ? answer.result : answer;
        if (!isRecord(state)) {
            throw new EvccError('/api/state answered something that is not EVCC\'s state');
        }
        this.#state = state;

        return state;
    }

    /** A tariff's rates, fetched again when older than a minute (or when `fresh`). */
    async #rates(tariff: TariffType, fresh = false) : Promise<Rate[]> {
        const cached = this.#tariffs.get(tariff);
        if (cached && !fresh && Date.now() - cached.at < TARIFF_MAX_AGE_MS) {
            return cached.rates;
        }

        const rates = parseRates(await this.#request('GET', `/api/tariff/${tariff}`));
        this.#tariffs.set(tariff, { at: Date.now(), rates });

        return rates;
    }

    /** One request; with a password, logs in once on a 401 and asks again (EV-1). */
    async #request(method: string, path: string) : Promise<unknown> {
        let response = await this.#send(method, path);
        if (response.status === 401 && this.#password !== undefined) {
            await this.#login();
            response = await this.#send(method, path);
        }
        if (!response.ok) {
            throw new EvccError(`${method === 'GET' ? '' : `${method} `}${path} answered ${response.status}${await reasonOf(response)}`);
        }

        const text = await response.text();
        try {
            return text === '' ? null : (JSON.parse(text) as unknown);
        } catch {
            return text;
        }
    }

    #send(method: string, path: string) : Promise<HostResponse> {
        return this.#host.fetch(`${this.#base}${path}`, {
            method,
            timeoutMs: REQUEST_TIMEOUT_MS,
            ...(this.#cookie ? { headers: { cookie: this.#cookie } } : {}),
        });
    }

    async #login() : Promise<void> {
        const response = await this.#host.fetch(`${this.#base}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password: this.#password }),
            timeoutMs: REQUEST_TIMEOUT_MS,
        });
        if (!response.ok) {
            throw new EvccError(response.status === 401 ? 'EVCC refused the admin password' : `logging in answered ${response.status}${await reasonOf(response)}`);
        }

        const cookie = /(?:^|[\s,])(auth=[^;,\s]+)/.exec(response.headers['set-cookie'] ?? '')?.[1];
        if (!cookie) {
            throw new EvccError('logged in, but EVCC\'s cookie did not reach the driver');
        }
        this.#cookie = cookie;
    }
}

function messageOf(error: unknown) : string {
    return error instanceof Error ? error.message : String(error);
}

/** EVCC's own words for a refusal: `{"error": …}`, or the text it sent. */
async function reasonOf(response: HostResponse) : Promise<string> {
    try {
        const text = (await response.text()).trim();
        if (text === '') {
            return '';
        }
        try {
            const parsed: unknown = JSON.parse(text);
            if (isRecord(parsed) && typeof parsed.error === 'string') {
                return `: ${parsed.error}`;
            }
        } catch {
            // Not JSON: the text itself.
        }

        return `: ${text.slice(0, 200)}`;
    } catch {
        return '';
    }
}

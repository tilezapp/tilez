import { z } from 'zod';
import { ENERGY_PRICE_ZONES } from '@tilez/driver-sdk';
import { placeholderName, secret, secretKeys } from '@tilez/model';
import { allowedMethods, headersProblem, urlProblem } from './http_api_request.ts';
import { INFLUX_COMPARISONS } from './influx_query.ts';

export { formatHeaders, headersProblem, parseHeaders } from './http_api_request.ts';

// The Uconnect brands, as the form offers them (the driver's table: `uconnect.ts`, UCONNECT_BRANDS).
const UCONNECT_BRAND_LABELS = {
    FIAT_EU: 'Fiat, Europe', FIAT_US: 'Fiat, US', FIAT_CANADA: 'Fiat, Canada', FIAT_ASIA: 'Fiat, Asia',
    ALFA_ROMEO_EU: 'Alfa Romeo, Europe', ALFA_ROMEO_US_CANADA: 'Alfa Romeo, US and Canada', ALFA_ROMEO_ASIA: 'Alfa Romeo, Asia',
    JEEP_EU: 'Jeep, Europe', JEEP_US: 'Jeep, US', JEEP_ASIA: 'Jeep, Asia',
    MASERATI_EU: 'Maserati, Europe', MASERATI_US_CANADA: 'Maserati, US and Canada', MASERATI_ASIA: 'Maserati, Asia',
    CHRYSLER_US: 'Chrysler, US', CHRYSLER_CANADA: 'Chrysler, Canada', DODGE_US: 'Dodge, US', RAM_US: 'Ram, US',
} as const;
export const UCONNECT_BRAND_NAMES = Object.keys(UCONNECT_BRAND_LABELS) as [keyof typeof UCONNECT_BRAND_LABELS, ...(keyof typeof UCONNECT_BRAND_LABELS)[]];

// The configuration each built-in driver takes, with its credential fields marked (decision §12).
// A separate entry point (`@tilez/drivers/config`), so that the driver Worker does not carry zod.
// The built-in manifests (`manifests.ts`) hold these as `configSchema`.

const refreshInterval = z.number().positive().optional().meta({ title: 'Refresh every', description: 'Seconds.' });
/** Refuses a text with what `problemOf` says of it. */
const saying = (problemOf: (text: string) => string | undefined) => (text: string, context: z.RefinementCtx) : void => {
    const message = problemOf(text);

    if (message !== undefined) {
        context.addIssue({ code: 'custom', message });
    }
};
const URL_PATTERN = /^https?:\/\//i;
const URL_MESSAGE = 'The address must start with http:// or https://';
/** A place's coordinates, on a connection. */
const latitude = z.number({ error: 'Type a number, such as 50.85' }).min(-90, 'Latitude goes from -90 to 90').max(90, 'Latitude goes from -90 to 90')
    .meta({ title: 'Latitude', description: 'Of the place, such as 50.85. A map app shows it when you touch and hold the place.' });
const longitude = z.number({ error: 'Type a number, such as 4.35' }).min(-180, 'Longitude goes from -180 to 180').max(180, 'Longitude goes from -180 to 180')
    .meta({ title: 'Longitude', description: 'Of the place, such as 4.35. A map app shows it when you touch and hold the place.' });
/** The same in a data source, each tile its own place: a data source's form shows two lines of a description. */
const sourcePlace = {
    lat: latitude.meta({ title: 'Latitude', description: 'Such as 50.85. Hold the place in a map app.' }),
    lon: longitude.meta({ title: 'Longitude', description: 'Such as 4.35. Hold the place in a map app.' }),
};
const units = z.enum(['metric', 'imperial']).optional().meta({ title: 'Units', description: 'Metric (°C, km/h, mm) when empty, or imperial (°F, mph, in).' });
const language = z.string().optional().meta({ title: 'Language', description: 'A language code, such as en or nl, for descriptions and warnings. This device\'s language when empty.' });
const currentEvery = z.number().positive().optional().meta({ title: 'Current conditions every', description: 'Minutes; 15 when empty.' });
const forecastEvery = z.number().positive().optional().meta({ title: 'Forecasts every', description: 'Minutes; 30 when empty.' });
/**
 * A receiving driver's connection (data-logging.md DL-13): the name in its address on the hub, which
 * tells it from another of its kind (its signature), and the secret that lets only its device push.
 */
const pushConfig = z.object({
    path: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use only letters, digits, - and _ (up to 64)').meta({ title: 'Name', description: 'Part of the address the device sends to. Letters, digits, - and _ only.' }),
    secret: secret(z.string()).optional().meta({ secret: true, title: 'Secret', description: 'Keeps others from sending here. Leave it empty and the hub makes one.' }),
});
const port = z.number({ error: 'Type a number, such as 80' }).int('A port is a whole number').min(1, 'Ports go from 1 to 65535').max(65_535, 'Ports go from 1 to 65535').optional().describe('Leave it empty unless you changed it (80).');

export const DRIVER_CONFIG_SCHEMAS = {
    homewizardp1: z.object({ host: z.string().min(1).meta({ title: 'Address', description: "The meter's address, such as 192.168.1.70" }), port, refreshInterval }),
    anna: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The Smile gateway's address, such as 192.168.1.80" }),
        port,
        username: z.string().optional().describe('Usually smile. Only needed if the gateway asks you to log in.'),
        password: secret(z.string()).optional().describe('the gateway\'s Smile ID, on its label'),
        refreshInterval,
    }),
    airgradient: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The sensor's address, such as 192.168.1.90" }),
        refreshInterval,
    }),
    hubitat: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The hub's address, such as 192.168.1.20" }),
        appId: z.union([z.number().int('Type the number of the Maker API app').positive('Type the number of the Maker API app'), z.string().regex(/^\d+$/, 'Type the number of the Maker API app')], { error: 'Type the number of the Maker API app' }).meta({ title: 'Maker API app ID', description: 'The number after /apps/api/ in the Maker API app\'s links, in Hubitat under Apps.' }),
        token: secret(z.string().min(1)).meta({ secret: true, title: 'Access token', description: 'In Hubitat\'s Maker API app: the part after access_token= in its links.' }),
        refreshInterval,
    }),
    influx: z.object({
        url: z.string().regex(URL_PATTERN, URL_MESSAGE).meta({ title: 'Address', description: 'InfluxDB\'s address, such as http://192.168.1.20:8086' }),
        org: z.string().optional().meta({ title: 'Organization', description: 'Your organization in InfluxDB, for InfluxDB 2 and later.' }),
        database: z.string().optional().describe('the database, or the bucket mapped to one'),
        token: secret(z.string()).optional().meta({ secret: true, title: 'API token', description: 'Only if your InfluxDB asks for one.' }),
        refreshInterval,
    }),
    evcc: z.object({
        url: z.string().regex(URL_PATTERN, URL_MESSAGE).meta({ title: 'Address', description: 'The address of evcc, such as http://192.168.1.30:7070' }),
        password: secret(z.string()).optional().describe('the admin password, only where EVCC asks for it'),
        refreshInterval,
    }),
    homey: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The Homey's address, such as 192.168.1.50" }),
        key: secret(z.string().min(1)).meta({ secret: true, title: 'API key', description: 'An API key, made in Homey\'s settings under API keys' }),
        homeyId: z.string().optional().meta({ title: 'Homey ID', description: 'Filled in when you test the connection, to find the Homey if its address changes.' }),
        refreshInterval,
    }),
    homeassistant: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "Home Assistant's address, such as 192.168.1.10, or a web address such as https://ha.example.com" }),
        port: port.describe('Leave it empty unless you changed it (8123). Not used with an https:// address.'),
        token: secret(z.string().min(1)).meta({ secret: true, title: 'Access token', description: 'A long-lived access token, made in your Home Assistant profile under Security' }),
        refreshInterval,
    }),
    hue: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The bridge's address, such as 192.168.1.40" }),
        key: secret(z.string()).optional().meta({ secret: true, title: 'Key', description: 'Leave it empty. Press the button on the bridge, then Test the connection: Tilez fills it in.' }),
        bridgeId: z.string().optional().meta({ title: 'Bridge ID', description: 'Filled in when you test the connection. Leave it as it is.' }),
        refreshInterval,
    }),
    uconnect: z.object({
        brand: z.enum(UCONNECT_BRAND_NAMES).optional().meta({ title: 'Brand and region', description: 'The app you log in to, and its region; Fiat, Europe when empty. Your cars of every brand are listed.', 'x-labels': UCONNECT_BRAND_LABELS }),
        email: z.string().min(1).meta({ title: 'Email', description: 'The email you log in to the brand’s app with (Fiat, Jeep, Alfa Romeo, …).' }),
        password: secret(z.string().min(1)).meta({ secret: true, title: 'Password', description: 'The password of that login.' }),
        pin: secret(z.string().regex(/^\d{4}$/)).optional().meta({ secret: true, title: 'PIN', description: 'The app\'s four-digit PIN, to start charging or the climate. Without it, Tilez only shows the car\'s data.' }),
        refreshInterval: z.number().positive().optional().meta({ title: 'Refresh every', description: 'Seconds; 600 when empty.' }),
    }),
    // An ESPHome device's native API (esphome-driver spec EH-1), or its /metrics page (EH-11).
    esphome: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The device's address, such as 192.168.1.60" }),
        via: z.enum(['api', 'metrics']).optional().meta({
            title: 'Connection',
            description: 'Read only needs prometheus: in the device\'s YAML, and updates every 15 seconds.',
            'x-labels': { api: 'Live (can switch and set)', metrics: 'Read only, without a key' },
        }),
        port: port.describe('Leave it empty unless you changed it (6053; 80 read only).'),
        key: secret(z.string()).optional().meta({ secret: true, title: 'Encryption key', description: 'In the device\'s YAML, under api: encryption: key:. Leave it empty if the device has none.' }),
        mac: z.string().optional().meta({ title: 'MAC address', description: 'Filled in when you test the connection.' }),
    }),
    // An MQTT broker (mqtt-driver spec MQ-1).
    mqtt: z.object({
        host: z.string().min(1).regex(/^[^/]*$/, 'Type only the address, without mqtt://').meta({ title: 'Address', description: "The broker's address, such as 192.168.1.20" }),
        port: port.describe('1883 when empty. Encrypted connections (TLS, often port 8883) are not supported yet.'),
        username: z.string().optional().describe('Only if your broker asks for one.'),
        password: secret(z.string()).optional().describe('Goes with the username.'),
        topics: z.string().optional().meta({ title: 'Topics to choose from', description: 'What to list when you pick a topic, such as zigbee2mqtt/#, home/#; every topic when empty.' }),
    }),
    // Any HTTP API (http-api-driver spec HA-1 to HA-5). The headers are one credential, a line each (§7).
    'http-api': z.object({
        url: z.string().min(1).superRefine(saying(urlProblem)).meta({ title: 'Address', description: 'The address to ask, such as https://my-api.com/v1/{room}. What is between { and } is filled in by each tile.' }),
        headers: secret(z.string().superRefine(saying((text) => (placeholderName(text) === undefined ? headersProblem(text) : undefined)))).optional().meta({ secret: true, title: 'Headers', description: 'Sent with every request. A token usually goes in one named Authorization, as Bearer and the token.', 'x-headers': true }),
        key: secret(z.string()).optional().meta({ secret: true, title: 'Key', description: 'For an API that wants its key in the address: write {key} there, and the key here.' }),
        get: z.boolean().optional().meta({ title: 'Allow GET', description: 'Asks for something. Tiles that show a value need it.', default: true }),
        post: z.boolean().optional().meta({ title: 'Allow POST', description: 'Sends something, when you tap a tile.' }),
        put: z.boolean().optional().meta({ title: 'Allow PUT', description: 'Changes something, when you tap a tile.' }),
        refreshInterval: z.number().positive().optional().meta({ title: 'Refresh every', description: 'Seconds; 60 when empty.' }),
    }).refine((config) => allowedMethods(config).length > 0, { path: ['get'], message: 'allow at least one of GET, POST and PUT' }),
    // A Renson Healthbox 3.0 on the LAN (renson-driver spec RE-1).
    renson: z.object({
        host: z.string().min(1).meta({ title: 'Address', description: "The Healthbox's address, such as 192.168.1.60" }),
        port,
        key: secret(z.string()).optional().meta({ secret: true, title: 'API key', description: 'The Healthbox\'s API key, from Renson. None is sent when empty.' }),
        refreshInterval,
    }),
    // Tilez Cloud's weather (public-services.md SV-15). The place is each data source's (SV-23); a connection from before still has one, for its tiles.
    'casa-weather': z.object({
        units,
        // The words are the server's own, for the weather's codes (SV-22).
        lang: z.string().optional().meta({ title: 'Language', description: 'Of the descriptions, such as "light rain": en, nl, fr or de; English for any other. This device\'s language when empty.' }),
        currentEvery,
        forecastEvery,
    }),
    // The history of the Tilez Hub the device is paired with (data-logging.md DL-22): nothing to set.
    'tilez-hub': z.object({ refreshInterval }),
    // Readings a device pushes to a Tilez Hub (data-logging.md DL-13): its address there, and its secret.
    webserver: pushConfig,
    // An Ambient Weather station's "Customized" upload (DL-15), on the Webserver driver.
    'ambient-weather': pushConfig,
    // Tilez Cloud's radar (radar-tile.md RD-17): no key. The place is each data source's (RD-22).
    'casa-radar': z.object({
        mapKey: secret(z.string()).optional().meta({ secret: true, title: 'Map key', description: 'A free CARTO basemaps key (carto.com/basemaps), for CARTO’s dark map. Without one, OpenStreetMap’s map, darkened.' }),
    }),
    // Tilez Cloud's prices (public-services.md SV-17, SV-18, SV-21). `slots` has no default (QSV-14).
    'casa-prices': z.object({
        zone: z.enum(Object.keys(ENERGY_PRICE_ZONES) as [keyof typeof ENERGY_PRICE_ZONES, ...(keyof typeof ENERGY_PRICE_ZONES)[]]).meta({ title: 'Region', description: 'Where you buy your electricity.', 'x-labels': ENERGY_PRICE_ZONES }),
        slots: z.enum(['hour', 'quarter']).meta({
            title: 'Prices per',
            description: 'As your contract prices it. Its tariff sheet says “Belpex H” or “uur” per hour, and “Epex 15’”, “eSpot_15” or “kwartier” per quarter-hour.',
            'x-labels': { hour: 'Hour', quarter: 'Quarter-hour' },
        }),
        multiplier: z.number().optional().meta({ title: 'Multiplier', description: 'What the market price is multiplied by; 1 when empty. If your tariff sheet says “0.11 × Belpex”, type 1.1 (its number times 10).' }),
        markup: z.number().optional().meta({ title: 'Markup', description: 'Added to it, in EUR/kWh; 0 when empty.' }),
        gridCosts: z.number().optional().meta({ title: 'Grid costs and levies', description: 'Added to it, in EUR/kWh; 0 when empty.' }),
        vat: z.number().min(0).max(100).optional().meta({ title: 'VAT', description: 'A percentage, on top of the whole; 0 when empty.' }),
        refreshInterval,
    }),
    // The demo home (demo-driver spec DM-4, DM-5): nothing is required.
    demo: z.object({
        seed: z.string().optional().meta({ title: 'Variation', description: 'Any word gives another demo home. Empty: the usual one.' }),
        clock: z.string().regex(/^(live|([01]\d|2[0-3]):[0-5]\d)$/, 'live, or a time of day such as 12:30').optional().meta({ title: 'Clock', description: 'Live, or a time of day such as 12:30, for screenshots.' }),
        season: z.enum(['live', 'summer', 'winter']).optional().meta({ title: 'Season', description: 'Live, or a summer or a winter day, for screenshots.' }),
        refreshInterval,
    }),
} as const;

export type BuiltInDriverName = keyof typeof DRIVER_CONFIG_SCHEMAS;

/**
 * A parameter whose values the driver lists (`Driver.choices`, M-2), with the parameters it waits
 * for (`x-dependsOn`, spec §5.6 F-4). zod's `meta` replaces, so everything goes in at once.
 */
/** `none`: what leaving it out means, in words, where it is not nothing ("The whole device"). */
const listed = (title: string, description: string, dependsOn?: readonly string[], none?: string) : z.ZodString =>
    z.string().meta({ title, description, 'x-choices': true, ...(dependsOn ? { 'x-dependsOn': [...dependsOn] } : {}), ...(none ? { 'x-none': none } : {}) });
/**
 * A listed parameter whose value may also be typed (`x-typed`, an example of one), since the list may
 * miss some. `listening`: the list grows while the driver listens, so it is asked for only while it is
 * shown, and again and again; the text says so meanwhile (`x-grows`).
 */
const orTyped = <T extends z.ZodType>(schema: T, example: string, listening?: string) : T =>
    schema.meta({ ...schema.meta(), 'x-typed': example, ...(listening ? { 'x-grows': listening } : {}) }) as T;
/** What a tile has a use for the parameter: to show a value, to send commands, only to send them, or either (`x-for`, dashboard-editor spec §5.6). */
const onlyFor = <T extends z.ZodType>(use: 'reading' | 'commands' | 'sending' | 'setting' | 'both' | 'starting', schema: T) : T => schema.meta({ ...schema.meta(), 'x-for': use }) as T;
/** Polled drivers tell their readings apart by the `device` tag (`selectReadings`). */
const byDevice = z.literal('device').meta({ title: 'Tag', description: 'readings are told apart by their device' });
const refreshEvery = z.number().positive().optional().meta({ title: 'Refresh every', description: 'seconds; the connection\'s setting when empty' });

/** The methods that take a body. */
const SENDS_A_BODY = { method: ['POST', 'PUT'] };

/** One of InfluxDB's two ways to a value (F-3): a measurement and a field. */
const CALCULATION_LABELS = { last: 'Last', mean: 'Average', min: 'Lowest', max: 'Highest', sum: 'Total' } as const;
/** A tag that the points read must have, or not have (Grafana's "WHERE"). */
const influxFilter = z
    .looseObject({
        tag: listed('Tag', 'One of the measurement\'s tags.', ['../measurement']),
        // Not zod's `default`, which would make it a field a filter must have.
        op: z.enum(INFLUX_COMPARISONS).optional().meta({ title: 'Condition', default: '=', 'x-labels': { '=': 'Is', '!=': 'Is not', '=~': 'Matches', '!~': 'Doesn\'t match' } }),
        value: orTyped(listed('Value', 'One of the tag\'s values. For Matches, a pattern, such as kitchen|bedroom for either.', ['tag']), 'kitchen'),
    })
    .meta({ title: 'Filter' });
const influxByField = z.looseObject({
    measurement: listed('Measurement', 'what is measured', []),
    field: listed('Field', 'which of its fields', ['measurement']),
    where: z.array(influxFilter).optional().meta({ title: 'Filters', description: 'Only what has these tags, such as one room or one device. With more than one, all of them must hold.', 'x-dependsOn': ['measurement'] }),
    func: z.enum(['last', 'mean', 'min', 'max', 'sum']).optional().meta({ title: 'Calculation', description: 'Per interval, or over the whole period. Empty: the last value, or the average per interval.', 'x-labels': CALCULATION_LABELS, 'x-dependsOn': ['field'] }),
    // Values to pick, and one's own (number-fields.md NF-4, issue #44).
    period: z.string().optional().meta({ title: 'Period', description: 'a history over this long, such as 24h or 7d; a single value when empty', 'x-dependsOn': ['field'], 'x-suggest': ['1h', '6h', '12h', '24h', '7d', '30d'] }),
    grouping: z.string().optional().meta({ title: 'Group by', description: 'One value per interval, such as 1h or 1d; an interval without values repeats the one before.', 'x-dependsOn': ['field'], 'x-suggest': ['1m', '5m', '15m', '30m', '1h', '1d'] }),
    tz: z.string().optional().meta({ title: 'Time zone', description: 'where the intervals start, such as Europe/Brussels; UTC when empty', 'x-dependsOn': ['field'], 'x-suggest': 'time-zone', 'x-none': 'UTC' }),
}).meta({ title: 'Measurement and field', description: 'a measurement and one of its fields, as a value or a history' });

/** InfluxDB's other way: a query of its own. */
const influxByQuery = z.looseObject({
    // Written in a screen of its own (long-text.md LT-2, issue #42).
    query: z.string().meta({ title: 'Query', description: 'An InfluxQL query. Tilez fills in dates written as {{…}}.', 'x-long': 'code' }),
}).meta({ title: 'Query', description: 'an InfluxQL query of its own' });

/** EVCC's first way (evcc-driver spec EV-4 to EV-8): a part of the state, and a value in it. */
const evccByValue = z.looseObject({
    part: listed('Part', 'the site, the grid, a PV meter, a loadpoint, a vehicle, …', []),
    value: listed('Value', 'one of its values; all of them together when empty', ['part'], 'All of its values').optional(),
}).meta({ title: 'A value', description: 'Any of evcc\'s values, such as a loadpoint\'s charging power.' });

/** EVCC's other way (EV-9 to EV-12): a tariff's prices. */
const evccByTariff = z.looseObject({
    tariff: listed('Tariff', 'The grid price, the feed-in price, the planner\'s price, CO\u2082 or the solar forecast.', []),
    read: z
        .enum(['rates', 'current', 'next', 'lowest', 'highest', 'average'])
        .optional()
        .meta({
            title: 'Show',
            description: 'The prices to come when empty.',
            'x-labels': { rates: 'The prices to come', current: 'The price now', next: 'The next price', lowest: 'The lowest', highest: 'The highest', average: 'The average' },
            'x-dependsOn': ['tariff'],
        }),
}).meta({ title: 'Prices', description: 'a tariff: the price now, the prices to come, the lowest' });

/** Homey's first way (homey-driver spec HO-6): a device, and one of its values. */
const homeyDevice = z.looseObject({
    device: listed('Device', 'One of the Homey\'s devices, with its room.', []),
    capability: listed('Value', 'One of the device\'s values, or a camera\'s video or picture. Empty: the whole device.', ['device'], 'The whole device').optional(),
}).meta({ title: 'Device', description: 'A lamp, a sensor, a camera or another device.' });

/** Homey's other way (HO-17): a logic variable, kept as a value of the device `variables`. */
const homeyVariable = z.looseObject({
    device: z.literal('variables'),
    capability: listed('Variable', 'One of the Homey\'s Logic variables.', []),
}).meta({ title: 'Variable', description: 'One of the Homey\'s Logic variables.' });

/** A weather source: the current conditions or the forecast. */
const weatherSource = z.object({
    read: listed('Show', 'the current conditions, or the forecast for the forecast tile', []),
    // Only for the current conditions: a forecast is read whole (issue #19).
    value: z.string().optional().meta({ title: 'Value', description: 'which of the current conditions; all of them together when empty', 'x-choices': true, 'x-dependsOn': ['read'], 'x-showWhen': { read: ['current'] }, 'x-none': 'All current conditions' }),
});

/** A zod object as a JSON Schema to put inside another, without the `$schema` of a document. */
function inner(schema: z.ZodType) : Record<string, unknown> {
    const { $schema: _schema, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;

    return rest;
}

/**
 * The parameters of each built-in driver's data sources, in the order they are chosen (M-1,
 * dashboard-editor spec §6.1), with what each waits for and, for InfluxDB, its two ways
 * (§5.6). The manifests hold these as `sourceSchema`.
 */
export const DRIVER_SOURCE_SCHEMAS = {
    homewizardp1: z.object({
        tag: byDevice,
        tagValue: listed('Meter', 'the electricity meter, or the water meter connected to it', []),
        attribute: listed('Value', 'which of the meter\'s values', ['tagValue']),
    }),
    anna: z.object({
        tag: byDevice,
        tagValue: listed('Device', 'the thermostat, the water heater or the heat pump', []),
        // Left out: the device whole; the thermostat's is the thermostat role (device-roles.md DR-2).
        attribute: listed('Value', 'One of the device\'s values. Empty: the whole device, which a thermostat tile can show.', ['tagValue'], 'The whole device').optional(),
    }),
    airgradient: z.object({
        attribute: listed('Value', 'which of the sensor\'s values', []),
    }),
    hubitat: z.object({
        device: listed('Device', 'one of the hub\'s devices that the Maker API app includes', []),
        attribute: listed('Value', 'which of the device\'s values; all of them when empty', ['device'], 'The whole device').optional(),
        refreshInterval: refreshEvery,
    }),
    // "Refresh every" beside the two ways (`oneOf`, which zod cannot say of an object's own fields).
    // Loose objects: the ways' fields and those beside them are one object's, which a closed one would refuse.
    influx: z.looseObject({
        refreshInterval: refreshEvery,
    }).meta({ oneOf: [inner(influxByField), inner(influxByQuery)] }),
    evcc: z.looseObject({
        refreshInterval: refreshEvery,
    }).meta({ oneOf: [inner(evccByValue), inner(evccByTariff)] }),
    // `anyOf`, not `oneOf`: a variable's source has the fields of a device's.
    homey: z.looseObject({
        // Chosen under "Start a flow" (tiles.md TA-10), not beside the device.
        flow: onlyFor('starting', listed('Flow', 'One of the Homey\'s flows, for a tap to start, in place of a device.', []).optional()),
        refreshInterval: refreshEvery,
    }).meta({ anyOf: [inner(homeyDevice), inner(homeyVariable)] }),
    homeassistant: z.object({
        entity: listed('Entity', 'one of Home Assistant’s entities, with its area', []),
        attribute: listed('Value', 'One of its other values. Empty: its state, or the whole light or thermostat.', ['entity'], 'Its state').optional(),
        refreshInterval: refreshEvery,
    }),
    hue: z.object({
        kind: listed('What', 'a light, a room, a zone or a sensor', []),
        item: listed('Which', 'by its name on the bridge', ['kind']),
        value: listed('Value', 'what to show of it; the whole light for a light, a room or a zone when empty', ['item'], 'The whole light').optional(),
        refreshInterval: refreshEvery,
    }),
    demo: z.object({
        device: listed('Device', 'one of the demo home’s devices, by room', []),
        value: listed('Value', 'one of the device’s values; all of them together when empty', ['device'], 'The whole device').optional(),
        history: z
            .enum(['1h', '24h', '7d', 'today', 'yesterday'])
            .optional()
            .meta({ title: 'History', description: 'a number’s past, for a graph or a sparkline: the last hour, 24 hours or 7 days, today since midnight, or yesterday; the value now when empty', 'x-dependsOn': ['value'] }),
        refreshInterval: refreshEvery,
    }),
    // The place, then what to show of its weather (SV-15, SV-23).
    'casa-weather': z.object({ ...sourcePlace, ...weatherSource.shape }),
    // A value the hub logs, as InfluxDB's measurement and field (data-logging.md DL-22).
    'tilez-hub': z.object({
        value: listed('Value', 'one of the values the Tilez Hub logs (its admin page, Data logging)', []),
        func: z.enum(['last', 'mean', 'min', 'max', 'sum']).optional().meta({ title: 'Function', description: 'Per interval, or over the whole period without Group by. The average when empty.', 'x-labels': CALCULATION_LABELS, 'x-dependsOn': ['value'] }),
        period: z.string().optional().meta({ title: 'Period', description: 'a history over this long, such as 24h or 7d; the latest value when empty', 'x-dependsOn': ['value'], 'x-suggest': ['1h', '6h', '12h', '24h', '7d', '30d'] }),
        grouping: z.string().optional().meta({ title: 'Group by', description: 'One value per interval, such as 15m or 1h; an interval without values repeats the one before. Empty: every value (grouped above 5000).', 'x-dependsOn': ['value'], 'x-suggest': ['1m', '5m', '15m', '30m', '1h', '1d'] }),
        refreshInterval: refreshEvery,
    }),
    // The area a radar tile shows: its own, so that one connection serves several (radar-tile.md RD-22).
    'casa-radar': z.object({
        ...sourcePlace,
        zoom: z.number().int().min(3).max(9).optional().meta({ title: 'Zoom', description: 'From 3 (a continent) to 9 (a city); 6 when empty.', 'x-none': '6' }),
        // `default` only says what the driver does when it is left out (`casa_radar.ts`): the form's switch shows it.
        smooth: z.boolean().optional().meta({ title: 'Smooth', description: 'The rain drawn smooth rather than in blocks.', default: true }),
    }),
    // A field of what the device pushes (DL-13): every one is logged as it first comes.
    webserver: z.object({
        attribute: listed('Value', 'One of the values the device sends.', []),
    }),
    'ambient-weather': z.object({
        attribute: listed('Value', 'one of the station’s readings, in metric or US units', []),
    }),
    'casa-prices': z.object({
        read: z.enum(['rates', 'current', 'next', 'lowest', 'highest', 'average']).meta({
            title: 'Show',
            description: 'the prices, for a graph or a sparkline; the price now; the next price; the lowest, the highest or the average',
            'x-labels': { rates: 'The prices', current: 'The price now', next: 'The next price', lowest: 'The lowest', highest: 'The highest', average: 'The average' },
        }),
        // Left out: the prices to come, as EVCC's tariffs read them.
        window: z.enum(['today', 'tomorrow', 'todayAndTomorrow']).optional().meta({
            title: 'Over',
            description: 'the prices to come when empty; or today’s, tomorrow’s (once published, early afternoon), or both days',
            'x-labels': { today: 'Today', tomorrow: 'Tomorrow', todayAndTomorrow: 'Today and tomorrow' },
            'x-none': 'The prices to come',
            'x-showWhen': { read: ['rates', 'lowest', 'highest', 'average'] },
        }),
        refreshInterval: refreshEvery,
    }),
    uconnect: z.object({
        vehicle: listed('Car', 'one of the account’s cars', []),
        value: listed('Value', 'the battery, the range, fuel, climate, …; all of them together when empty', ['vehicle'], 'The whole car').optional(),
    }),
    // One entity by its domain and name (EH-2), such as sensor/Temperature.
    esphome: z.object({
        entity: listed('Entity', 'one of the device’s entities: its sensors, switches, lights, climates and covers', []),
    }),
    // A topic, and a value of its JSON messages (mqtt-driver spec MQ-6, MQ-9, MQ-13).
    mqtt: z.object({
        topic: onlyFor('reading', orTyped(listed('Topic', 'The topic to show. Type it, or pick one that has sent something.', []), 'zigbee2mqtt/lamp', 'Listening for topics…')),
        value: onlyFor('reading', orTyped(listed('Value', 'For a topic that sends several values at once (JSON): one of them.', ['topic'], 'The whole message').optional(), 'battery')),
        // From when its value counts as old (MQ-13).
        staleAfter: onlyFor('reading', z.string().optional().meta({
            title: 'Stale after',
            description: 'Marks the value as old when nothing comes in for this long, such as 10m or 1h.',
            'x-dependsOn': ['topic'],
            'x-suggest': ['30s', '1m', '5m', '15m', '1h', '6h', '1d'],
            'x-labels': { '30s': '30 seconds', '1m': '1 minute', '5m': '5 minutes', '15m': '15 minutes', '1h': '1 hour', '6h': '6 hours', '1d': '1 day' },
            'x-none': 'Never',
        })),
        setTopic: z.string().min(1).regex(/^[^+#]+$/, 'One topic, without + or #').optional().meta({ title: 'Command topic', description: 'The topic a tap sends to, such as zigbee2mqtt/lamp/set.', 'x-dependsOn': ['topic'], 'x-for': 'commands' }),
        // What a value is sent as, where not as it is read (MQ-14).
        message: onlyFor('setting', z.string().optional().meta({
            title: 'Message',
            description: 'What is sent, with {value} where the value goes, such as {"setpoint": {value}}. Empty: the value in the shape it is read.',
            'x-dependsOn': ['setTopic'],
            'x-long': 'code',
            'x-takesValue': true,
            'x-none': 'As it is read',
        })),
    }),
    // A request, and a value of its answer (http-api-driver spec HA-7 to HA-12): a method only to send with.
    'http-api': z.object({
        method: onlyFor('sending', z.string().optional().meta({ title: 'Method', description: 'How the request is sent: GET, POST or PUT, of those the connection allows.', 'x-choices': true, 'x-onlyChoice': 'taken' })),
        values: onlyFor('both', z.record(z.string(), z.union([z.string(), z.number()])).optional().meta({ title: 'Address', description: 'What goes in the address, for each name between { and } in it. Where a tile sets a value, {value} stands for it.', 'x-form': 'driver', 'x-inline': true })),
        bodyType: onlyFor('sending', z.enum(['json', 'text']).optional().meta({ title: 'Body is', description: 'What the body holds.', default: 'json', 'x-labels': { json: 'JSON', text: 'Plain text' }, 'x-showWhen': SENDS_A_BODY, 'x-optional': true })),
        body: onlyFor('sending', z.string().optional().meta({ title: 'Body', description: 'What the request sends along. It may be empty. Where a tile sets a value, {value} stands for it, such as {"setpoint": {value}}.', 'x-long': 'code', 'x-jsonUnless': { bodyType: 'text' }, 'x-showWhen': SENDS_A_BODY, 'x-optional': true })),
        path: onlyFor('reading', orTyped(z.string().meta({ title: 'Value', description: 'The value to show: pick it from the answer, or type where it is, as JSONPath.', 'x-choices': true, 'x-dependsOn': [], 'x-asksWith': ['values'] }), '$.current.temperature')),
        refreshInterval: refreshEvery,
    }),
    renson: z.object({
        tag: byDevice,
        tagValue: listed('Room', 'one of the Healthbox’s rooms', []),
        attribute: listed('Value', 'the air flow, temperature, humidity, CO₂, VOC, or the boost; all of them together when empty', ['tagValue'], 'The whole room').optional(),
    }),
} as const satisfies Record<BuiltInDriverName, z.ZodObject>;

/**
 * Seconds between refreshes of a source that sets no `refreshInterval` of its own. P1 and Anna:
 * what the legacy drivers meant (they kept it in a field they never read and polled every 30 s).
 */
const DEFAULT_REFRESH_S: Readonly<Record<BuiltInDriverName, number>> = { homewizardp1: 5, anna: 15, airgradient: 30, hubitat: 15, influx: 5, evcc: 10, homey: 15, homeassistant: 15, hue: 2, uconnect: 600, esphome: 5, mqtt: 5, 'http-api': 60, renson: 5, demo: 5, 'casa-weather': 900, 'casa-prices': 60, 'casa-radar': 300, 'tilez-hub': 60, webserver: 300, 'ambient-weather': 300 };
// A receiving driver is not read: its device pushes. Its interval says when a value is late (three of them).
const FIXED_REFRESH: ReadonlySet<BuiltInDriverName> = new Set(['webserver', 'ambient-weather']);

/** The refresh interval of a source, in seconds: its own, the connection's, or the driver's default. */
export function refreshIntervalS(driver: string, config: Readonly<Record<string, unknown>>, sourceInterval?: number) : number {
    const configured = typeof config.refreshInterval === 'number' && config.refreshInterval > 0 ? config.refreshInterval : undefined;
    if (!isBuiltInDriverName(driver)) {
        return sourceInterval ?? configured ?? 30;
    }
    if (FIXED_REFRESH.has(driver)) {
        return DEFAULT_REFRESH_S[driver];
    }

    return sourceInterval ?? configured ?? DEFAULT_REFRESH_S[driver];
}

export function isBuiltInDriverName(driver: string) : driver is BuiltInDriverName {
    return Object.hasOwn(DRIVER_CONFIG_SCHEMAS, driver);
}

/**
 * Credentials that drivers no longer take, but that connections from before still hold: kept out of
 * the dashboards' files and out of a source's signature (signature.ts), which would change with them.
 */
const FORMER_SECRET_KEYS: Partial<Record<BuiltInDriverName, readonly string[]>> = {
    // Until 2026-12-26 (public-services.md SV-2).
    'casa-weather': ['serviceKey'],
    'casa-prices': ['serviceKey'],
};

/** The config keys of a driver that hold credentials; none for a driver that is not built in. */
export function driverSecretKeys(driver: string) : string[] {
    return isBuiltInDriverName(driver) ? [...secretKeys(DRIVER_CONFIG_SCHEMAS[driver]), ...(FORMER_SECRET_KEYS[driver] ?? [])] : [];
}

/** Problems with a connection's config, as messages; empty when it is valid. */
export function checkDriverConfig(driver: string, config: unknown) : string[] {
    if (!isBuiltInDriverName(driver)) {
        return [`no built-in driver named "${driver}"`];
    }

    const schema = DRIVER_CONFIG_SCHEMAS[driver];
    const result = schema.safeParse(config, { error: plainMessage });
    if (result.success) {
        return [];
    }

    const properties = (inner(schema).properties ?? {}) as Record<string, { title?: unknown } | undefined>;

    return result.error.issues.map((issue) => {
        const key = String(issue.path[0] ?? '');
        const title = properties[key]?.title;

        return `${typeof title === 'string' ? title : labelOf(key) || 'Connection'}: ${issue.message}`;
    });
}

/** A field's name as its form labels it when the schema gives no title: `refreshInterval` is "Refresh interval". */
function labelOf(name: string) : string {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();

    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a check says when its schema gives no message of its own: words a person can act on, not the validator's. */
function plainMessage(issue: z.core.$ZodRawIssue) : string {
    switch (issue.code) {
        case 'invalid_type':
            return issue.input === undefined ? 'This is needed' : issue.expected === 'number' ? 'Type a number' : issue.expected === 'boolean' ? 'Choose on or off' : 'Type some text';
        case 'too_small':
            return issue.origin === 'string' ? 'This is needed' : `Use ${String(issue.minimum)} or more`;
        case 'too_big':
            return `Use ${String(issue.maximum)} or less`;
        case 'invalid_value':
            return 'Choose one of the choices';
        default:
            return 'Check what you typed';
    }
}

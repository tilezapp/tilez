import type { BuiltInDriverName } from '@tilez/drivers/config';

// The examples of the dashboard reference (reference_pages.ts): a tile of each type, and a connection
// of each driver with a tile that reads it. The tiles read the demo home, so that one pasted into a
// dashboard with the demo connection shows something at once. The test checks that each is a valid
// dashboard, that the drivers take the settings and parameters, and that the demo home has the
// devices, values and commands the tiles name.

type Json = Record<string, unknown>;

/** The connection the tile examples read: the demo home, which needs no settings. */
export const DEMO_CONNECTION_NAME = 'demo';
export const DEMO_CONNECTION = { driver: 'demo', config: {} } as const;

const demo = (device: string, value?: string, history?: string) : Json => ({
    connection: DEMO_CONNECTION_NAME,
    params: { device, ...(value ? { value } : {}), ...(history ? { history } : {}) },
});

/** A tile of each type, by type: a tile as it goes in a screen's `tiles`. */
export const TILE_EXAMPLES: Readonly<Record<string, Json>> = {
    action: {
        type: 'action',
        label: 'Charge now',
        layout: { x: 1, y: 1, width: 1, height: 1 },
        dataSource: demo('ev-charger'),
        options: { command: 'mode', argument: 'now', icon: 'car-bolt' },
    },
    clock: {
        type: 'clock',
        label: 'New York',
        layout: { x: 1, y: 1, width: 2, height: 1 },
        options: { showDate: true, dateFormat: 'EEE d MMM', timeFormat: 'h:mm a', timeZone: 'America/New_York' },
    },
    radar: {
        type: 'radar',
        label: 'Rain',
        layout: { x: 1, y: 1, width: 2, height: 2 },
        dataSource: demo('weather', 'radar'),
        options: { loop: true, showTime: true },
    },
    forecast: {
        type: 'forecast',
        label: 'Weather',
        layout: { x: 1, y: 1, width: 4, height: 2 },
        dataSource: demo('weather', 'forecast'),
        options: { horizon: 'medium', slots: 6 },
    },
    graph: {
        type: 'graph',
        label: 'Solar and use today',
        layout: { x: 1, y: 1, width: 4, height: 2 },
        dataSources: {
            solar: demo('energy', 'pv', 'today'),
            use: demo('energy', 'house', 'today'),
        },
        options: {
            graph: {
                series: [
                    { source: 'solar', label: 'Solar', color: '#ffcc00', fill: 'fade' },
                    { source: 'use', label: 'Use', color: '#4fb3ff' },
                ],
                unit: 'W',
                numberFormat: '0',
            },
        },
    },
    image: {
        type: 'image',
        label: 'Garden',
        layout: { x: 1, y: 1, width: 2, height: 2 },
        dataSource: demo('garden-camera', 'snapshot'),
        options: { fit: 'cover' },
    },
    light: {
        type: 'light',
        label: 'Floor lamp',
        layout: { x: 1, y: 1, width: 1, height: 1 },
        dataSource: demo('living-lamp'),
    },
    solar: {
        type: 'solar',
        label: 'Energy',
        layout: { x: 1, y: 1, width: 3, height: 3 },
        dataSources: {
            pv: demo('energy', 'pv'),
            use: demo('energy', 'house'),
            grid: demo('energy', 'grid'),
            battery: demo('energy', 'batteryPower'),
            soc: demo('energy', 'batterySoc'),
        },
        options: { pv: 'pv', load: 'use', grid: 'grid', batteryCharge: 'battery', batterySoc: 'soc' },
    },
    status: {
        type: 'status',
        label: 'Car charger',
        layout: { x: 1, y: 1, width: 1, height: 1 },
        dataSource: demo('ev-charger', 'mode'),
        options: {
            command: 'mode',
            states: [
                { value: 'pv', text: 'Solar', icon: 'solar-panel' },
                { value: 'now', text: 'Now', icon: 'car-bolt', color: '#ffcc00' },
                { value: 'off', text: 'Off', icon: 'bolt-slash' },
            ],
        },
    },
    switch: {
        type: 'switch',
        label: 'Coffee machine',
        layout: { x: 1, y: 1, width: 1, height: 1 },
        dataSource: demo('coffee-machine', 'switch'),
        options: { onIcon: 'mug-hot', offIcon: 'mug-saucer', onColor: '#ffcc00' },
    },
    table: {
        type: 'table',
        label: 'Outside today',
        layout: { x: 1, y: 1, width: 2, height: 1 },
        dataSources: {
            low: demo('weather-station', 'lowestToday'),
            high: demo('weather-station', 'highestToday'),
        },
        options: {
            columns: [{ label: '', width: 2 }, { label: '°C' }],
            rows: [
                ['Lowest', { source: 'low', numberFormat: '0.0', color: '#4fb3ff' }],
                ['Highest', { source: 'high', numberFormat: '0.0', color: '#ff8c00' }],
            ],
        },
    },
    text: {
        type: 'text',
        layout: { x: 1, y: 1, width: 4, height: 1 },
        options: { text: 'Welcome home', size: 28, align: 'left' },
    },
    thermostat: {
        type: 'thermostat',
        label: 'Living room',
        layout: { x: 1, y: 1, width: 2, height: 2 },
        dataSource: demo('thermostat'),
        options: { gauge: { min: 15, max: 25 } },
    },
    value: {
        type: 'value',
        label: 'Outside',
        titleIcon: 'temperature-half',
        layout: { x: 1, y: 1, width: 2, height: 2 },
        dataSource: demo('weather-station', 'temperature'),
        options: { numberFormat: '0.0', unit: '°C', gauge: { min: -10, max: 35 } },
    },
    video: {
        type: 'video',
        label: 'Driveway',
        layout: { x: 1, y: 1, width: 2, height: 2 },
        options: { url: 'rtsp://192.168.1.5:554/stream1' },
    },
};

/** A connection of a driver, and a tile that reads it: its type, title and options, and the data source's `params`. */
export interface ConnectionExample {
    /** The connection's name in the example: any name will do. */
    readonly name: string;
    readonly config: Json;
    readonly params: Json;
    readonly tile: Json;
}

/**
 * The built-in drivers a dashboard can have a connection of: all but those that receive what a device
 * pushes, which run only on a Tilez Hub (data-logging.md DL-13).
 */
export type DashboardDriverName = Exclude<BuiltInDriverName, 'webserver' | 'ambient-weather'>;

/** A connection of each built-in driver a dashboard can have, with a tile that reads it. Ids such as a Homey device's are made up: the editor writes the real ones. */
export const CONNECTION_EXAMPLES: Readonly<Record<DashboardDriverName, ConnectionExample>> = {
    airgradient: {
        name: 'air',
        config: { host: '192.168.1.90' },
        params: { attribute: 'co2' },
        tile: { type: 'value', label: 'CO₂', options: { unit: 'ppm' } },
    },
    anna: {
        name: 'anna',
        config: { host: '192.168.1.80', username: 'smile', password: 'your Smile ID' },
        params: { tag: 'device', tagValue: 'thermostat' },
        tile: { type: 'thermostat', label: 'Living room' },
    },
    'casa-prices': {
        name: 'prices',
        config: { zone: 'BE', slots: 'quarter', multiplier: 1.1, markup: 0.02, gridCosts: 0.12, vat: 6 },
        params: { read: 'rates', window: 'todayAndTomorrow' },
        tile: { type: 'graph', label: 'Electricity prices', options: { graph: { type: 'bar', series: [{ source: 'primary', color: '#4fb3ff' }], unit: 'EUR/kWh', numberFormat: '0.000' } } },
    },
    'casa-weather': {
        name: 'weather',
        config: {},
        params: { lat: 50.85, lon: 4.35, read: 'forecast' },
        tile: { type: 'forecast', label: 'Weather' },
    },
    demo: {
        name: 'demo',
        config: {},
        params: { device: 'energy', value: 'pv' },
        tile: { type: 'value', label: 'Solar', options: { unit: 'W' } },
    },
    esphome: {
        name: 'living-sensor',
        config: { host: '192.168.1.60', key: 'the key from the device’s YAML' },
        params: { entity: 'sensor/Temperature' },
        tile: { type: 'value', label: 'Living room', options: { unit: '°C' } },
    },
    evcc: {
        name: 'evcc',
        config: { url: 'http://192.168.1.30:7070' },
        params: { part: 'site', value: 'pvPower' },
        tile: { type: 'value', label: 'Solar', options: { unit: 'W' } },
    },
    homeassistant: {
        name: 'home',
        config: { host: '192.168.1.10', token: 'your long-lived access token' },
        params: { entity: 'sensor.outdoor_temperature' },
        tile: { type: 'value', label: 'Outside', options: { numberFormat: '0.0', unit: '°C' } },
    },
    homewizardp1: {
        name: 'p1',
        config: { host: '192.168.1.70' },
        params: { tag: 'device', tagValue: 'power', attribute: 'power' },
        tile: { type: 'value', label: 'Power', options: { unit: 'W' } },
    },
    homey: {
        name: 'homey',
        config: { host: '192.168.1.50', key: 'your API key' },
        params: { device: '23ee9305-c992-494e-a448-10af1084532b', capability: 'measure_temperature' },
        tile: { type: 'value', label: 'Bedroom', options: { numberFormat: '0.0', unit: '°C' } },
    },
    hubitat: {
        name: 'hubitat',
        config: { host: '192.168.1.20', appId: 12, token: 'your Maker API access token' },
        params: { device: '7', attribute: 'temperature' },
        tile: { type: 'value', label: 'Office', options: { numberFormat: '0.0', unit: '°C' } },
    },
    hue: {
        name: 'hue',
        config: { host: '192.168.1.40', key: 'filled in when the bridge pairs' },
        params: { kind: 'light', item: '3f2c8e1a-5b7d-4c9e-8a1f-2d6b9c0e4a71' },
        tile: { type: 'light', label: 'Kitchen' },
    },
    influx: {
        name: 'influx',
        config: { url: 'http://192.168.1.20:8086', database: 'home' },
        params: { measurement: 'solar', field: 'pv_power', where: [{ tag: 'inverter', value: 'roof' }], func: 'mean', period: '24h', grouping: '1h', tz: 'Europe/Brussels' },
        tile: { type: 'graph', label: 'Solar, last 24 hours', options: { graph: { series: [{ source: 'primary', color: '#ffcc00', fill: 'fade' }], unit: 'W' } } },
    },
    mqtt: {
        name: 'broker',
        config: { host: '192.168.1.20' },
        params: { topic: 'zigbee2mqtt/bedroom-sensor', value: 'temperature' },
        tile: { type: 'value', label: 'Bedroom', options: { numberFormat: '0.0', unit: '°C' } },
    },
    'http-api': {
        name: 'my-api',
        config: { url: 'https://my-api.com/v1/{location}/{room}', headers: 'Authorization: Bearer your token' },
        params: { values: { location: 'home', room: 'kitchen' }, path: '$.current.temperature' },
        tile: { type: 'value', label: 'Kitchen', options: { numberFormat: '0.0', unit: '°C' } },
    },
    'tilez-hub': {
        name: 'history',
        config: {},
        params: { value: '8a9ad835c5babbdc', period: '24h' },
        tile: { type: 'graph', label: 'Living room, last 24 hours', options: { graph: { series: [{ source: 'primary', color: '#ff9f43', fill: 'fade' }], unit: '°C' } } },
    },
    'casa-radar': {
        name: 'radar',
        config: {},
        params: { lat: 50.85, lon: 4.35, zoom: 6 },
        tile: { type: 'radar', label: 'Rain' },
    },
    renson: {
        name: 'healthbox',
        config: { host: '192.168.1.60' },
        params: { tag: 'device', tagValue: '1', attribute: 'co2' },
        tile: { type: 'value', label: 'Bedroom CO₂', options: { unit: 'ppm' } },
    },
    uconnect: {
        name: 'car',
        config: { email: 'you@example.com', password: 'your password' },
        params: { vehicle: 'ZFAEFAC39MX000001', value: 'soc' },
        tile: { type: 'value', label: 'Battery', options: { unit: '%' } },
    },
};

/** A connection example as a whole dashboard: the connection, and a screen with the tile that reads it. */
export function connectionDashboard(driver: DashboardDriverName) : Json {
    const example = CONNECTION_EXAMPLES[driver];
    const { options, ...tile } = example.tile;

    return {
        schemaVersion: 4,
        connections: { [example.name]: { driver, config: example.config } },
        screens: [
            {
                name: 'Home',
                tiles: [{ ...tile, layout: { x: 1, y: 1, width: 2, height: 2 }, dataSource: { connection: example.name, params: example.params }, ...(options ? { options } : {}) }],
            },
        ],
    };
}

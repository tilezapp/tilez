import { z } from 'zod';
import type { DriverCategory, DriverManifest } from '@tilez/driver-sdk';
import { TILEZ_CLOUD_HOST } from './casa_services.ts';
import { DRIVER_CONFIG_SCHEMAS, DRIVER_SOURCE_SCHEMAS, type BuiltInDriverName } from './config.ts';

/**
 * The Tilez Hub history driver's one host (data-logging.md DL-22): no address on any network
 * (`.invalid` is reserved for that); the app's bridge sends what goes there to the device's own hub.
 */
export const TILEZ_HUB_HISTORY_HOST = 'hub.tilez.invalid';

// The manifests of the built-in drivers: the same format and the same gate as installed drivers
// (proposal §6.3, "no privileged second path"), without the consent step, since they ship with the
// app. Each reaches only the device or server its configuration names. A separate entry point
// (`@tilez/drivers/manifests`), for the page: it carries zod, which the driver Worker does not need.

// The categories are the owner's (driver-categories.md DC-3, DC-6); the demo has none.

// The service types are those the systems announced on a real home network
// (2026-10-16); the AirGradient announced none. iOS browses only types listed in its Info.plist
// (apps/ios/project.yml).
const DETAILS: Readonly<Record<BuiltInDriverName, { name: string; description: string; category?: DriverCategory; configHosts: string[]; hosts?: string[]; ws?: boolean; tcp?: boolean; mdns?: string; receives?: true }>> = {
    homewizardp1: { name: 'HomeWizard P1 meter', description: 'Power, energy and water use from your meter. Switch on Local API in the HomeWizard app first.', category: 'energy', configHosts: ['host'], mdns: '_hwenergy._tcp' },
    anna: { name: 'Plugwise Anna', description: 'Thermostat and boiler readings from the Smile gateway.', category: 'climate', configHosts: ['host'], mdns: '_plugwise._tcp' },
    airgradient: { name: 'AirGradient', description: 'Air quality from an AirGradient sensor on your network.', category: 'climate', configHosts: ['host'] },
    hubitat: { name: 'Hubitat Elevation', description: 'Devices of a Hubitat hub, live, through its Maker API app.', category: 'hubs', configHosts: ['host'], ws: true, mdns: '_hubitat._tcp' },
    influx: { name: 'InfluxDB', description: 'Values and graphs from an InfluxDB database.', category: 'database', configHosts: ['url'] },
    evcc: { name: 'EVCC', description: 'Chargers, vehicles, solar, grid and dynamic prices from evcc, and set its charging mode.', category: 'energy', configHosts: ['url'] },
    // Its realtime socket: socket.io over a WebSocket on the same host (homey-driver HO-5).
    homey: { name: 'Homey', description: 'Devices of a Homey Pro, live.', category: 'hubs', configHosts: ['host'], ws: true, mdns: '_homey._tcp' },
    // Its WebSocket API on the same host and port (home-assistant-driver HA-5).
    homeassistant: { name: 'Home Assistant', description: 'Lights, switches, sensors and more from Home Assistant, live, and control them.', category: 'hubs', configHosts: ['host'], ws: true, mdns: '_home-assistant._tcp' },
    hue: { name: 'Philips Hue', description: 'Lights, rooms, zones, scenes and sensors of a Hue Bridge, with live updates.', category: 'hubs', configHosts: ['host'], mdns: '_hue._tcp' },
    // Only the Tilez Hub its connection names (public-services.md SV-20).
    'casa-weather': { name: 'Tilez weather', description: 'Current weather and forecasts from Tilez Cloud, each tile for its own place. Weather data by Open-Meteo.com (CC BY 4.0), in Belgium and the Netherlands from KNMI.', category: 'weather', configHosts: [], hosts: [TILEZ_CLOUD_HOST] },
    // The device's own Tilez Hub (data-logging.md DL-22), by a placeholder host the app sends there.
    'tilez-hub': { name: 'Tilez Hub history', description: 'The values your Tilez Hub logs, now or over time, for graphs.', category: 'database', configHosts: [], hosts: [TILEZ_HUB_HISTORY_HOST] },
    // They reach nothing: their devices push to the hub (data-logging.md DL-13).
    webserver: { name: 'Sent to the hub', description: 'Values a device sends to your Tilez Hub over the web. Only on a Tilez Hub.', configHosts: [], receives: true },
    'ambient-weather': { name: 'Ambient Weather', description: 'Readings an Ambient Weather station pushes to your Tilez Hub (its Customized upload), in metric and US units. Only on a Tilez Hub.', category: 'weather', configHosts: [], receives: true },
    // The page loads the pictures and the map itself (radar-tile.md RD-7), as an image tile's picture.
    'casa-radar': { name: 'Tilez radar', description: 'Weather radar of the past two hours, for the radar tile, from Tilez Cloud, without a key. Each tile has its own place and zoom, in Europe or the USA. Radar: KMI/RMI and EUMETNET OPERA, CC BY 4.0; NOAA/NWS.', category: 'weather', configHosts: [], hosts: [TILEZ_CLOUD_HOST] },
    'casa-prices': { name: 'Tilez energy prices', description: 'Today\'s and tomorrow\'s electricity prices, as your contract charges them, from Tilez Cloud. Prices: Energy-Charts (Fraunhofer ISE), CC BY 4.0.', category: 'energy', configHosts: [], hosts: [TILEZ_CLOUD_HOST] },
    // The native API's TCP port on the device its connection names (esphome-driver spec EH-1, EH-9).
    esphome: {
        name: 'ESPHome',
        description: 'Sensors, switches, lights, climate and covers of an ESPHome device, live; or read only, without a key.',
        category: 'hubs',
        configHosts: ['host'],
        tcp: true,
        mdns: '_esphomelib._tcp',
    },
    // Only the broker its connection names (mqtt-driver spec MQ-1).
    mqtt: {
        name: 'MQTT',
        description: 'Values from any topic of an MQTT broker, live, and messages sent to one.',
        category: 'hubs',
        configHosts: ['host'],
        tcp: true,
    },
    // Only the server its connection's address names (http-api-driver.md HA-1); no category: any kind of system.
    'http-api': { name: 'HTTP API', description: 'Values from any web address that answers with JSON or text, and requests sent to it.', configHosts: ['url'] },
    // Only the Healthbox its connection names (renson-driver spec RE-2).
    renson: { name: 'Renson Healthbox', description: 'Air flow, temperature, humidity, CO₂ and VOC per room of a Renson Healthbox 3.0, and each room\'s boost.', category: 'climate', configHosts: ['host'] },
    // No network at all (demo-driver spec DM-2).
    demo: { name: 'Demo home', description: 'A simulated home: lights, climate, solar and a battery, meters, a car charger, the weather and prices, without any device.', configHosts: [] },
    // The brands' login sites (`UCONNECT_BRANDS`), their API gateways, and the AWS identity pools.
    uconnect: {
        name: 'Fiat, Jeep, Alfa Romeo, … (Uconnect)',
        description: 'Battery or fuel, range, charging and climate of cars with the Uconnect app; start charging, and switch the climate on or off.',
        category: 'energy',
        configHosts: [],
        hosts: [
            'loginmyuconnect.fiat.com', 'login-us.fiat.com', 'login-iap.fiat.com', 'login-stage-us.fiat.com',
            'login.alfaromeo.com', 'login-us.alfaromeo.com', 'login-iap.alfaromeo.com',
            'login-us.chrysler.com', 'login-stage-us.chrysler.com',
            'login.maserati.com', 'login-us.maserati.com', 'accounts.au1.gigya.com',
            'login.jeep.com', 'login-us.jeep.com', 'login-iap.jeep.com',
            'login-us.dodge.com', 'login-us.ramtrucks.com',
            '*.fcagcv.com', 'cognito-identity.eu-west-1.amazonaws.com', 'cognito-identity.us-east-1.amazonaws.com',
        ],
    },
};

function manifestOf(id: BuiltInDriverName) : DriverManifest {
    const details = DETAILS[id];

    return {
        id,
        name: details.name,
        version: '1.0.0',
        description: details.description,
        ...(details.category ? { category: details.category } : {}),
        entry: 'driver.js',
        permissions: { hosts: details.hosts ?? [], configHosts: details.configHosts, ws: details.ws ?? false, tcp: details.tcp ?? false },
        configSchema: z.toJSONSchema(DRIVER_CONFIG_SCHEMAS[id]) as Record<string, unknown>,
        sourceSchema: z.toJSONSchema(DRIVER_SOURCE_SCHEMAS[id]) as Record<string, unknown>,
        ...(details.mdns ? { discovery: { mdns: details.mdns, configField: 'host' } } : {}),
        ...(details.receives ? { receives: true } : {}),
    };
}

/** Drivers there used to be: why a dashboard's connection of one no longer works, and what to do instead, if anything (radar-tile.md RD-18). */
export const RETIRED_DRIVERS: Readonly<Record<string, string>> = {
    rainviewer: 'RainViewer is no longer supported: add a Tilez radar connection, choose it as this tile\'s data source, and fill in the place there',
    openweathermap: 'OpenWeatherMap is no longer supported: add a Tilez weather connection, choose it as this tile\'s data source, and fill in the place there',
    ebusd: 'eBUS heating (ebusd) is no longer supported: let ebusd send its values to an MQTT broker, and add an MQTT connection to that broker',
    myvaillant: 'Vaillant, Bulex, … heating (myVAILLANT cloud) is no longer supported',
};

export const BUILT_IN_MANIFESTS: Readonly<Record<BuiltInDriverName, DriverManifest>> = {
    homewizardp1: manifestOf('homewizardp1'),
    anna: manifestOf('anna'),
    airgradient: manifestOf('airgradient'),
    hubitat: manifestOf('hubitat'),
    influx: manifestOf('influx'),
    evcc: manifestOf('evcc'),
    homey: manifestOf('homey'),
    homeassistant: manifestOf('homeassistant'),
    hue: manifestOf('hue'),
    uconnect: manifestOf('uconnect'),
    esphome: manifestOf('esphome'),
    mqtt: manifestOf('mqtt'),
    'http-api': manifestOf('http-api'),
    renson: manifestOf('renson'),
    demo: manifestOf('demo'),
    'casa-weather': manifestOf('casa-weather'),
    'casa-prices': manifestOf('casa-prices'),
    'casa-radar': manifestOf('casa-radar'),
    'tilez-hub': manifestOf('tilez-hub'),
    webserver: manifestOf('webserver'),
    'ambient-weather': manifestOf('ambient-weather'),
};

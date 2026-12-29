import type { Driver } from '@tilez/driver-sdk';
import { AirGradientDriver } from './airgradient.ts';
import { AnnaDriver } from './anna.ts';
import { CasaPricesDriver } from './casa_prices.ts';
import { CasaRadarDriver } from './casa_radar.ts';
import { CasaWeatherDriver } from './casa_weather.ts';
import { DemoDriver } from './demo.ts';
import { EsphomeDriver } from './esphome.ts';
import { MqttDriver } from './mqtt.ts';
import { EvccDriver } from './evcc.ts';
import { HomeWizardP1Driver } from './homewizard_p1.ts';
import { HomeAssistantDriver } from './home_assistant.ts';
import { HomeyDriver } from './homey.ts';
import { HttpApiDriver } from './http_api.ts';
import { HubitatDriver } from './hubitat.ts';
import { HueDriver } from './hue.ts';
import { InfluxDriver } from './influx.ts';
import { TilezHubDriver } from './tilez_hub.ts';
import { AmbientWeatherDriver } from './ambient_weather.ts';
import { WebserverDriver } from './webserver.ts';
import { RensonDriver } from './renson.ts';
import { UconnectDriver } from './uconnect.ts';

export { AirGradientDriver } from './airgradient.ts';
export { AnnaDriver } from './anna.ts';
export { CasaPricesDriver } from './casa_prices.ts';
export { CasaRadarDriver } from './casa_radar.ts';
export { CasaWeatherDriver } from './casa_weather.ts';
export { DemoDriver } from './demo.ts';
export { EsphomeDriver } from './esphome.ts';
export { MqttDriver } from './mqtt.ts';
export { EvccDriver } from './evcc.ts';
export { HomeWizardP1Driver } from './homewizard_p1.ts';
export { HomeAssistantDriver } from './home_assistant.ts';
export { HomeyDriver } from './homey.ts';
export { HttpApiDriver } from './http_api.ts';
export { HubitatDriver } from './hubitat.ts';
export { HueDriver } from './hue.ts';
export { InfluxDriver } from './influx.ts';
export { TilezHubDriver } from './tilez_hub.ts';
export { AmbientWeatherDriver } from './ambient_weather.ts';
export { WebserverDriver } from './webserver.ts';
export { RensonDriver } from './renson.ts';
export { UconnectDriver } from './uconnect.ts';

/** The built-in drivers by the name a connection's `driver` gives (their manifests: `manifests.ts`). */
const BUILT_IN_DRIVERS: Readonly<Record<string, () => Driver>> = {
    homewizardp1: () => new HomeWizardP1Driver(),
    anna: () => new AnnaDriver(),
    airgradient: () => new AirGradientDriver(),
    hubitat: () => new HubitatDriver(),
    influx: () => new InfluxDriver(),
    evcc: () => new EvccDriver(),
    homey: () => new HomeyDriver(),
    homeassistant: () => new HomeAssistantDriver(),
    hue: () => new HueDriver(),
    uconnect: () => new UconnectDriver(),
    esphome: () => new EsphomeDriver(),
    mqtt: () => new MqttDriver(),
    renson: () => new RensonDriver(),
    demo: () => new DemoDriver(),
    'casa-weather': () => new CasaWeatherDriver(),
    'casa-prices': () => new CasaPricesDriver(),
    'casa-radar': () => new CasaRadarDriver(),
    'tilez-hub': () => new TilezHubDriver(),
    webserver: () => new WebserverDriver(),
    'http-api': () => new HttpApiDriver(),
    'ambient-weather': () => new AmbientWeatherDriver(),
};

export function createBuiltInDriver(name: string) : Driver | undefined {
    return Object.hasOwn(BUILT_IN_DRIVERS, name) ? BUILT_IN_DRIVERS[name]?.() : undefined;
}

import type { ComponentType } from 'react';
import { EsphomeChoose, EsphomeConnectionPage, EsphomeSetup } from './esphome/esphome_setup.tsx';
import type { ChooseFlowProps, ConnectionPageProps, SetupFlowProps } from './flow_props.ts';
import { HaChoose, HaConnectionPage, HaSetup } from './ha/ha_setup.tsx';
import { HomeyChoose, HomeyConnectionPage, HomeySetup } from './homey/homey_setup.tsx';
import { HueChoose, HueConnectionPage, HueSetup } from './hue/hue_setup.tsx';

// The built-in drivers that have a setup flow in the app (driver-setup spec DS-1): adding or
// opening one of their connections shows the flow instead of the form. What every flow shares is
// in this folder (the steps, the wait, the driver probe, choosing tiles); each driver's own flow
// is in a folder of its own (`hue/`, `ha/`, `homey/`, `esphome/`).

export interface SetupFlow {
    /** Adding a connection. */
    readonly Setup: ComponentType<SetupFlowProps>;
    /** An existing connection's page. */
    readonly Page: ComponentType<ConnectionPageProps>;
    /** "What to show" for an existing connection, from Add a tile (editor-usability.md EU-29). */
    readonly Choose: ComponentType<ChooseFlowProps>;
}

const FLOWS: Readonly<Record<string, SetupFlow>> = {
    hue: { Setup: HueSetup, Page: HueConnectionPage, Choose: HueChoose },
    homeassistant: { Setup: HaSetup, Page: HaConnectionPage, Choose: HaChoose },
    homey: { Setup: HomeySetup, Page: HomeyConnectionPage, Choose: HomeyChoose },
    esphome: { Setup: EsphomeSetup, Page: EsphomeConnectionPage, Choose: EsphomeChoose },
};

/** The driver's flow; none for an installed driver, which keeps the form. */
export function setupFlowOf(driver: string, builtIn: boolean) : SetupFlow | undefined {
    return builtIn && Object.hasOwn(FLOWS, driver) ? FLOWS[driver] : undefined;
}

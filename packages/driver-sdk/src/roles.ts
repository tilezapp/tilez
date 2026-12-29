// Device roles (docs/specs/device-roles.md): what a device is, where the driver knows, read as one
// record and commanded alike from every driver. A role is a kind of value (`ValueKind`), so that a
// tile's slot asks for a light as it asks for a number (DR-1). Here, beside the driver contract, as
// the weather forecast is, so that drivers make these records and tiles read them without knowing
// each other. A record may hold more of the device's values than its role's.

/** The roles there are (DR-1); blinds, locks and others later in the same way. */
export const ROLES = ['light', 'thermostat'] as const;

export type Role = (typeof ROLES)[number];

/**
 * A light's state (DR-4, light-tile.md LT-1), each where the light has it. It takes `on`, `off`,
 * `setLevel` (0–100), `setColorTemperature` (K) and `setColor` (`#rrggbb`) (LT-4).
 */
export interface LightRecord {
    readonly switch: 'on' | 'off' | null;
    readonly level?: number;
    readonly colorMode?: 'CT' | 'RGB';
    readonly colorTemperature?: number;
    readonly color?: string;
}

/** What a thermostat is doing now (DR-5); `fan`: only moving the air (thermostat-tile.md TV-6). */
export type ThermostatState = 'heating' | 'cooling' | 'idle' | 'fan' | 'off';

/**
 * A thermostat's state (DR-5). It takes `set_setpoint` (a number, with the device's unit, range and
 * step) and, where it has modes, `set_mode` (one of them) (DR-6).
 */
export interface ThermostatRecord {
    /** The room's. */
    readonly temperature: number | null;
    /** The one that applies, following the mode (DR-7). */
    readonly setpoint: number | null;
    readonly mode?: string;
    readonly state?: ThermostatState;
    readonly humidity?: number;
    /** °C where left out. */
    readonly unit?: '°C' | '°F';
}

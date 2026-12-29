import type { CommandInfo, PriceSlot, Role, ValueInfo, WeatherForecast } from '@tilez/driver-sdk';
import { hexToRgb } from '@tilez/util';
import {
    atMinute,
    clamp,
    clearness,
    currentRecord,
    DAY,
    forecastInput,
    HOUR,
    localTimeOf,
    MINUTE,
    radiationOf,
    random,
    rawWeatherAt,
    smooth,
    sunElevation,
    sunTimes,
    TIME_ZONE,
    usualTemperature,
} from './demo_world.ts';
import { buildForecast, CURRENT_VALUES, unitsOf } from './weather.ts';
import { priceReadings, type PriceWindow } from './casa_prices.ts';
import { demoRadar } from './demo_radar.ts';
import type { TariffRead } from './evcc.ts';

// The demo home (demo-driver spec §2 to §4): its devices by room, each value a function of the time
// (DM-3), and what commands change (DM-14). Lights and plugs follow a day's routine; a command holds
// until the routine's next switch. The energy of a day (solar, the house, the battery, the car, the
// meters) is worked out in five-minute steps from midnight, so that the battery and the car keep
// what they were given, and the solar tile's quantities add up (DM-10).

const STEP = 5 * MINUTE;
const STEPS = DAY / STEP;
const PV_PEAK_W = 6000;
const INVERTER_W = 5500;
const BATTERY_WH = 10_000;
const BATTERY_W = 5000;
const CAR_WH = 60_000;
const CHARGER_W = 7400;
/** The energy market's slot. */
const PRICE_SLOT = 15 * MINUTE;
/** Smart charging takes the grid's power while the price is at most this, EUR/kWh: at night and at sunny noons. */
const SMART_PRICE_LIMIT = 0.2;
/** The car's charge limit until one is set, %. */
const DEFAULT_LIMIT_SOC = 90;
/** The garden camera's picture: a path in the app's own files (apps/app/public), image-tile.md IM-2. */
export const GARDEN_CAMERA_PICTURE = 'demo/garden-camera.jpg';

const round = (value: number, places = 1) : number => Math.round(value * 10 ** places) / 10 ** places;
const clock = (time: number) : string => new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);

/** One of a device's values: what it gives, and how to read it at a time. */
export interface DemoValue {
    readonly label: string;
    readonly gives: ValueInfo;
    readonly read: (time: number) => unknown;
}

export interface DemoDevice {
    readonly id: string;
    readonly label: string;
    readonly room: string;
    readonly kind: string;
    /** What it is, read whole (device-roles.md DR-2); a record of its values where it has none. */
    readonly role?: Role;
    readonly values: Readonly<Record<string, DemoValue>>;
    readonly commands: readonly CommandInfo[];
    /** The "Broken plug" (DM-16): its commands fail, and its readings now and then. */
    readonly fails?: boolean;
}

export interface Override {
    readonly value: unknown;
    /** When it was given, on the demo's clock. */
    readonly at: number;
}

/** A routine: the minutes of the local day something is on, as [from, to) pairs. */
type Routine = (time: number) => readonly (readonly [number, number])[];

interface LightSpec {
    readonly id: string;
    readonly label: string;
    readonly room: string;
    readonly kind: 'Dimmer' | 'Light' | 'Plug';
    readonly watts: number;
    /** The level the routine sets; a light without one does not dim. */
    readonly level?: number;
    /** White tones, or white tones and colors (light-tile.md LT-5). */
    readonly colors?: 'white' | 'full';
    readonly routine: Routine;
}

/** What a day of energy holds at each five-minute step (DM-10, DM-11). */
interface DaySeries {
    readonly batterySoc: Float64Array;
    readonly carSoc: Float64Array;
    readonly evPower: Float64Array;
    /** Energies from midnight to the step's start, Wh, by name. */
    readonly energy: Readonly<Record<string, Float64Array>>;
}

const ENERGIES = ['pv', 'house', 'gridImport', 'gridExport', 'heatPump', 'washer', 'dishwasher', 'fridge', 'oven', 'ev', 'coffee', 'water', 'gas'] as const;
type Energy = (typeof ENERGIES)[number];

const REFRESH: CommandInfo = { name: 'refresh', label: 'Refresh' };
const SWITCHING: readonly CommandInfo[] = [{ name: 'on', label: 'On' }, { name: 'off', label: 'Off' }];
const SET_LEVEL: CommandInfo = { name: 'setLevel', label: 'Set the level', argument: { kind: 'number', unit: '%', min: 0, max: 100 } };
/** A light's white tones, in kelvin, and the one it has until told otherwise. */
const WHITE_RANGE = { min: 2200, max: 6500 } as const;
const DEFAULT_WHITE = 2700;
/** A color light's color until told otherwise: a warm orange. */
const DEFAULT_COLOR = '#ff8a3d';
const SET_COLOR_TEMPERATURE: CommandInfo = { name: 'setColorTemperature', label: 'Set the white tone', argument: { kind: 'number', unit: 'K', ...WHITE_RANGE } };
const SET_COLOR: CommandInfo = { name: 'setColor', label: 'Set the color', argument: { kind: 'text' } };
const THERMOSTAT_MODES = [{ value: 'heat', label: 'Heat' }, { value: 'cool', label: 'Cool' }, { value: 'auto', label: 'Auto' }, { value: 'off', label: 'Off' }] as const;
// `smart` as evcc 0.316 and later (evcc-driver.md): the panels' surplus, and the grid's while the price is low.
const CHARGE_MODES = [{ value: 'off', label: 'Off' }, { value: 'now', label: 'Fast' }, { value: 'pv', label: 'Solar' }, { value: 'smart', label: 'Smart' }] as const;
const LIMIT_SOC = { min: 20, max: 100, step: 5 } as const;

const number = (label: string, unit: string | undefined, read: (time: number) => number, places = 1) : DemoValue => ({
    label,
    gives: { kind: 'number', ...(unit ? { unit } : {}) },
    read: (time) => round(read(time), places),
});
const text = (label: string, read: (time: number) => string) : DemoValue => ({ label, gives: { kind: 'text' }, read });

export class DemoHome {
    readonly devices: readonly DemoDevice[];

    #seed: string;
    /**
     * How long before it was given a command counts: none on a live clock, so that the past stays
     * as it was; on a fixed one (DM-5), which moves back and forth over ten minutes, longer than that.
     */
    #tolerance: number;
    #overrides: Map<string, Override>;
    #version = 0;
    #series = new Map<string, DaySeries>();
    /** The known prices by day and whether tomorrow's are out: they follow the clock alone, not commands. */
    #prices = new Map<string, readonly PriceSlot[]>();
    #forecast: { minute: number; forecast: WeatherForecast } | undefined;
    #lights: readonly LightSpec[];

    constructor(seed: string, overrides: Iterable<[string, Override]> = [], tolerance = 0) {
        this.#seed = seed;
        this.#tolerance = tolerance;
        this.#overrides = new Map(overrides);
        this.#lights = this.#lightSpecs();
        this.devices = this.#build();
    }

    get overrides() : ReadonlyMap<string, Override> {
        return this.#overrides;
    }

    /**
     * Applies a command to a device at `at` (DM-14). False for a command the device does not take;
     * throws for a value it refuses.
     */
    command(device: DemoDevice, name: string, argument: unknown, at: number) : boolean {
        if (!device.commands.some((command) => command.name === name)) {
            return false;
        }

        const set = (key: string, value: unknown) : void => {
            this.#overrides.set(key, { value, at });
        };
        switch (name) {
            case 'refresh':
                return true;
            case 'on':
            case 'off':
                set(`switch:${device.id}`, name);
                break;
            case 'setLevel': {
                const level = Number(argument);
                if (!Number.isFinite(level)) {
                    throw new Error('setLevel takes a number from 0 to 100');
                }
                set(`level:${device.id}`, clamp(Math.round(level), 0, 100));
                set(`switch:${device.id}`, level > 0 ? 'on' : 'off');
                break;
            }
            // A light's tone or color holds until the next one, as a real bulb's does; setting it switches it on.
            case 'setColorTemperature': {
                const kelvin = Number(argument);
                if (!Number.isFinite(kelvin)) {
                    throw new Error('setColorTemperature takes a number of kelvin');
                }
                set(`white:${device.id}`, clamp(Math.round(kelvin), WHITE_RANGE.min, WHITE_RANGE.max));
                set(`colorMode:${device.id}`, 'CT');
                set(`switch:${device.id}`, 'on');
                break;
            }
            case 'setColor': {
                if (typeof argument !== 'string' || !hexToRgb(argument)) {
                    throw new Error('setColor takes a color as #rrggbb');
                }
                set(`color:${device.id}`, argument.trim().toLowerCase());
                set(`colorMode:${device.id}`, 'RGB');
                set(`switch:${device.id}`, 'on');
                break;
            }
            case 'set_setpoint': {
                const setpoint = Number(argument);
                if (!Number.isFinite(setpoint)) {
                    throw new Error('set_setpoint takes a number of degrees');
                }
                set('setpoint', clamp(Math.round(setpoint * 2) / 2, 5, 30));
                break;
            }
            case 'set_mode':
                if (!THERMOSTAT_MODES.some((mode) => mode.value === argument)) {
                    throw new Error(`set_mode takes ${THERMOSTAT_MODES.map((mode) => mode.value).join(', ')}`);
                }
                set('thermostat-mode', argument);
                break;
            case 'mode':
                if (!CHARGE_MODES.some((mode) => mode.value === argument)) {
                    throw new Error(`mode takes ${CHARGE_MODES.map((mode) => mode.value).join(', ')}`);
                }
                set('charge-mode', argument);
                break;
            case 'limitsoc': {
                const limit = Number(argument);
                if (!Number.isFinite(limit)) {
                    throw new Error(`limitsoc takes a percentage from ${LIMIT_SOC.min} to ${LIMIT_SOC.max}`);
                }
                set('charge-limit', clamp(Math.round(limit / LIMIT_SOC.step) * LIMIT_SOC.step, LIMIT_SOC.min, LIMIT_SOC.max));
                break;
            }
            case 'push':
                set('doorbell', at);
                break;
            default:
                return false;
        }
        this.#version++;
        this.#series.clear();

        return true;
    }

    /** The forecast as the forecast tile reads it, worked out at most once a minute (DM-13). */
    forecast(time: number) : WeatherForecast {
        const minute = Math.floor(time / MINUTE);
        if (this.#forecast?.minute !== minute) {
            this.#forecast = { minute, forecast: buildForecast(forecastInput(this.#seed, time), time, 'metric') };
        }

        return this.#forecast.forecast;
    }

    // ---- Routines and what overrides them ---------------------------------------------------------

    /** The command `key` set, while it holds at `time`: from when it was given until `until` says. */
    #override(key: string, time: number, until?: (at: number) => number) : unknown {
        const override = this.#overrides.get(key);
        if (!override || time < override.at - this.#tolerance) {
            return undefined;
        }

        return until && time >= until(override.at) ? undefined : override.value;
    }

    /** The routine's next switch after `at`: its starts and ends today and tomorrow. */
    #nextSwitch(routine: Routine, at: number) : number {
        const today = localTimeOf(at).midnight;
        const tomorrow = localTimeOf(today + DAY + HOUR).midnight;
        const edges = [
            ...routine(at).flatMap(([from, to]) => [today + from * MINUTE, today + to * MINUTE]),
            ...routine(tomorrow).flatMap(([from, to]) => [tomorrow + from * MINUTE, tomorrow + to * MINUTE]),
        ];

        return Math.min(...edges.filter((edge) => edge > at), at + DAY);
    }

    #inRoutine(routine: Routine, time: number) : boolean {
        const { minute } = localTimeOf(time);

        return routine(time).some(([from, to]) => minute >= from && minute < to);
    }

    #isOn(light: LightSpec, time: number) : boolean {
        const commanded = this.#override(`switch:${light.id}`, time, (at) => this.#nextSwitch(light.routine, at));

        return commanded === undefined ? this.#inRoutine(light.routine, time) : commanded === 'on';
    }

    #level(light: LightSpec, time: number) : number {
        const commanded = this.#override(`level:${light.id}`, time, (at) => this.#nextSwitch(light.routine, at));

        return typeof commanded === 'number' ? commanded : (light.level ?? 100);
    }

    #lightPower(light: LightSpec, time: number) : number {
        if (!this.#isOn(light, time)) {
            return 0;
        }
        if (light.id === 'coffee-machine') {
            // Heats for three minutes after it is switched on, then keeps warm.
            const since = this.#switchedOnAt(light, time);
            return time - since < 3 * MINUTE ? 1200 : 40;
        }

        return light.watts * (light.level === undefined ? 1 : this.#level(light, time) / 100);
    }

    /** When a light that is on at `time` was switched on: by its command, or the routine's start. */
    #switchedOnAt(light: LightSpec, time: number) : number {
        const override = this.#overrides.get(`switch:${light.id}`);
        if (override && override.value === 'on' && time >= override.at - this.#tolerance && time < this.#nextSwitch(light.routine, override.at)) {
            return override.at;
        }
        const { midnight, minute } = localTimeOf(time);
        const start = light.routine(time).find(([from, to]) => minute >= from && minute < to)?.[0] ?? minute;

        return midnight + start * MINUTE;
    }

    #lightSpecs() : LightSpec[] {
        const sunset = (time: number) : number => Math.round((sunTimes(time).sunset - localTimeOf(time).midnight) / MINUTE);
        const weekday = (time: number) : boolean => {
            const { weekday: day } = localTimeOf(time);
            return day >= 1 && day <= 5;
        };
        const month = (time: number) : number => localTimeOf(time).month;

        return [
            { id: 'living-ceiling', label: 'Ceiling light', room: 'Living room', kind: 'Dimmer', watts: 40, level: 70, routine: (time) => [[sunset(time) - 15, 23 * 60]] },
            { id: 'living-lamp', label: 'Floor lamp', room: 'Living room', kind: 'Dimmer', watts: 12, level: 40, colors: 'full', routine: (time) => [[sunset(time) + 30, 23 * 60 + 30]] },
            { id: 'kitchen-light', label: 'Kitchen light', room: 'Kitchen', kind: 'Light', watts: 25, routine: () => [[6 * 60 + 45, 7 * 60 + 30], [18 * 60, 19 * 60 + 30]] },
            { id: 'bedroom-light', label: 'Bedroom light', room: 'Bedroom', kind: 'Dimmer', watts: 15, level: 30, colors: 'white', routine: () => [[6 * 60 + 30, 6 * 60 + 50], [22 * 60 + 30, 23 * 60 + 15]] },
            { id: 'desk-lamp', label: 'Desk lamp', room: 'Office', kind: 'Dimmer', watts: 10, level: 80, routine: (time) => (weekday(time) ? [[8 * 60 + 30, 17 * 60 + 30]] : []) },
            { id: 'bathroom-light', label: 'Bathroom light', room: 'Bathroom', kind: 'Light', watts: 18, routine: () => [[6 * 60 + 50, 7 * 60 + 20], [22 * 60 + 45, 23 * 60]] },
            { id: 'garden-path', label: 'Garden path', room: 'Garden', kind: 'Light', watts: 30, routine: (time) => [[sunset(time), 24 * 60]] },
            { id: 'garage-light', label: 'Garage light', room: 'Garage', kind: 'Light', watts: 20, routine: (time) => (weekday(time) ? [[7 * 60 + 35, 7 * 60 + 42], [17 * 60 + 50, 17 * 60 + 58]] : []) },
            { id: 'coffee-machine', label: 'Coffee machine', room: 'Kitchen', kind: 'Plug', watts: 40, routine: () => [[6 * 60 + 55, 7 * 60 + 20]] },
            { id: 'garden-pump', label: 'Garden pump', room: 'Garden', kind: 'Plug', watts: 400, routine: (time) => (month(time) >= 5 && month(time) <= 9 ? [[19 * 60, 19 * 60 + 30]] : []) },
            { id: 'christmas-tree', label: 'Christmas tree', room: 'Living room', kind: 'Plug', watts: 60, routine: (time) => (month(time) === 12 ? [[16 * 60 + 30, 23 * 60]] : []) },
            { id: 'broken-plug', label: 'Broken plug', room: 'Garage', kind: 'Plug', watts: 0, routine: () => [] },
        ];
    }

    // ---- The climate (DM-8, DM-9) ------------------------------------------------------------------

    #outside(time: number) : number {
        return rawWeatherAt(this.#seed, time).temperature;
    }

    #heatingSeason(time: number) : boolean {
        return usualTemperature(localTimeOf(time).dayOfYear) < 15;
    }

    /** The set point's routine changes: 07:00 and 22:30 in the heating season. */
    #setpointRoutine: Routine = (time) => (this.#heatingSeason(time) ? [[7 * 60, 22 * 60 + 30]] : []);

    #setpoint(time: number) : number {
        const commanded = this.#override('setpoint', time, (at) => this.#nextSwitch(this.#setpointRoutine, at));
        if (typeof commanded === 'number') {
            return commanded;
        }
        if (!this.#heatingSeason(time)) {
            return 24;
        }

        return this.#inRoutine(this.#setpointRoutine, time) ? 20.5 : 17;
    }

    #mode(time: number) : string {
        const commanded = this.#override('thermostat-mode', time);

        return typeof commanded === 'string' ? commanded : 'auto';
    }

    /** What the living room would be without heating or cooling: the outside, two hours late, and the sun through the windows. */
    #idle(time: number) : number {
        return clamp(17 + 0.4 * (this.#outside(time - 2 * HOUR) - 10) + 1.5 * (radiationOf(rawWeatherAt(this.#seed, time)) / 1000), 12, 31);
    }

    /** Where the thermostat takes the room (DM-9). */
    #target(time: number) : number {
        const idle = this.#idle(time);
        const setpoint = this.#setpoint(time);
        switch (this.#mode(time)) {
            case 'heat':
                return Math.max(idle, setpoint);
            case 'cool':
                return Math.min(idle, setpoint);
            case 'auto':
                return idle < setpoint ? setpoint : idle > setpoint + 1 ? setpoint + 0.5 : idle;
            default:
                return idle;
        }
    }

    #thermostatState(time: number) : string {
        if (this.#mode(time) === 'off') {
            return 'off';
        }

        const difference = this.#target(time) - this.#idle(time);

        return difference > 0.05 ? 'heating' : difference < -0.05 ? 'cooling' : 'idle';
    }

    /** The last change of the set point or the mode before `time`: from there the room moves to its new target. */
    #lastChange(time: number) : number {
        const { midnight } = localTimeOf(time);
        const routine = this.#heatingSeason(time) ? [midnight - 90 * MINUTE, midnight + 7 * HOUR, midnight + 22.5 * HOUR] : [midnight];
        const commands = ['setpoint', 'thermostat-mode'].map((key) => this.#overrides.get(key)?.at).filter((at): at is number => at !== undefined);

        return Math.max(time - 6 * HOUR, ...[...routine, ...commands].filter((change) => change <= time));
    }

    /** The living room's temperature: towards the target, about a degree in twenty minutes (DM-9). */
    #livingTemperature(time: number) : number {
        const change = this.#lastChange(time);
        const before = this.#target(change - MINUTE);
        const target = this.#target(time);

        return target + (before - target) * Math.exp(-(time - change) / (25 * MINUTE)) + 0.1 * smooth(this.#seed, 'living', time / (15 * MINUTE));
    }

    #heatPumpPower(time: number) : number {
        const difference = this.#target(time) - this.#idle(time);
        const catchingUp = Math.abs(this.#target(time) - this.#livingTemperature(time)) > 0.3 ? 1.5 : 1;
        if (difference > 0.05) {
            return clamp((300 + 350 * difference) * catchingUp, 300, 2800);
        }
        if (difference < -0.05) {
            return clamp((400 + 300 * -difference) * catchingUp, 400, 2800);
        }

        return 8;
    }

    #between(time: number, from: number, to: number) : boolean {
        const { minute } = localTimeOf(time);
        return minute >= from && minute < to;
    }

    #cooking(time: number) : boolean {
        return this.#between(time, 18 * 60, 19 * 60);
    }

    #showering(time: number) : boolean {
        return this.#between(time, 7 * 60, 7 * 60 + 20);
    }

    // ---- Appliances (DM-11) ------------------------------------------------------------------------

    #fridgePower(time: number) : number {
        const phase = random(this.#seed, 'fridge') * 40;
        return ((time / MINUTE + phase) % 40) < 14 ? 85 : 3;
    }

    #ovenPower(time: number) : number {
        const { dayIndex, minute } = localTimeOf(time);
        if (random(this.#seed, 'oven', dayIndex) > 0.6 || minute < 17 * 60 + 50 || minute >= 18 * 60 + 35) {
            return 0;
        }
        return minute % 4 < 3 ? 2000 : 300;
    }

    /** The washing machine's run of the day, if it runs: its start. */
    #washStart(time: number) : number | undefined {
        const { dayIndex, weekday } = localTimeOf(time);
        const chance = weekday === 0 || weekday === 6 ? 0.7 : 0.35;
        if (random(this.#seed, 'wash', dayIndex) > chance) {
            return undefined;
        }
        return atMinute(time, 9 * 60 + Math.round(random(this.#seed, 'wash-start', dayIndex) * 300));
    }

    /** Minutes into the run, or undefined when it does not run. */
    #washMinute(time: number) : number | undefined {
        const start = this.#washStart(time);
        return start === undefined || time < start ? undefined : (time - start) / MINUTE;
    }

    #washState(time: number) : string {
        const minute = this.#washMinute(time);
        if (minute === undefined || minute >= 135) return 'idle';
        if (minute < 60) return 'washing';
        if (minute < 90) return 'rinsing';
        if (minute < 105) return 'spinning';
        return 'done';
    }

    #washPower(time: number) : number {
        const minute = this.#washMinute(time);
        if (minute === undefined || minute >= 135) return 1;
        if (minute < 15) return 2000;
        if (minute < 60) return 150;
        if (minute < 90) return 100;
        if (minute < 105) return 450;
        return 3;
    }

    #dishwasherPower(time: number) : number {
        const { dayIndex } = localTimeOf(time);
        if (random(this.#seed, 'dishwasher', dayIndex) > 0.75) {
            return 0.5;
        }
        const start = atMinute(time, 20 * 60 + 30 + Math.round(random(this.#seed, 'dishwasher-start', dayIndex) * 45));
        const minute = (time - start) / MINUTE;
        if (minute < 0 || minute >= 120) return 0.5;
        if (minute < 20 || (minute >= 70 && minute < 85)) return 1800;
        return minute < 70 ? 120 : 60;
    }

    /** Everything else: the base load, a TV in the evening, computers on weekdays. */
    #otherPower(time: number) : number {
        const { weekday } = localTimeOf(time);
        const tv = this.#between(time, 19 * 60, 23 * 60) ? 120 : 0;
        const office = weekday >= 1 && weekday <= 5 && this.#between(time, 9 * 60, 17 * 60) ? 150 : 0;

        return 160 + 30 * smooth(this.#seed, 'base', time / (10 * MINUTE)) + tv + office;
    }

    /** The house without the car, W. */
    #housePower(time: number) : number {
        return this.#otherPower(time)
            + this.#fridgePower(time)
            + this.#ovenPower(time)
            + this.#washPower(time)
            + this.#dishwasherPower(time)
            + this.#heatPumpPower(time)
            + this.#lights.reduce((total, light) => total + this.#lightPower(light, time), 0);
    }

    #pvPower(time: number) : number {
        const weather = rawWeatherAt(this.#seed, time);
        const height = Math.sin(Math.max(0, sunElevation(time)) * (Math.PI / 180));
        // Clouds passing on a partly cloudy day.
        const passing = weather.cloud > 0.2 && weather.cloud < 0.8 ? 1 - 0.45 * weather.cloud * Math.max(0, smooth(this.#seed, 'passing', time / (4 * MINUTE))) : 1;

        return Math.min(INVERTER_W, PV_PEAK_W * height ** 1.15 * clearness(weather.cloud) * passing);
    }

    // ---- The car (DM-12) ---------------------------------------------------------------------------

    #carHome(time: number) : boolean {
        const { dayIndex, weekday, minute } = localTimeOf(time);
        if (weekday >= 1 && weekday <= 5) {
            const leaves = 7 * 60 + 40 + Math.round(random(this.#seed, 'leave', dayIndex) * 20 - 10);
            const arrives = 17 * 60 + 55 + Math.round(random(this.#seed, 'arrive', dayIndex) * 40 - 20);
            return minute < leaves || minute >= arrives;
        }
        return weekday !== 6 || minute < 10 * 60 || minute >= 13 * 60;
    }

    #chargeMode(time: number) : string {
        const commanded = this.#override('charge-mode', time);

        return typeof commanded === 'string' ? commanded : 'pv';
    }

    #limitSoc(time: number) : number {
        const commanded = this.#override('charge-limit', time);

        return typeof commanded === 'number' ? commanded : DEFAULT_LIMIT_SOC;
    }

    #evPower(time: number, carSoc: number) : number {
        if (!this.#carHome(time) || carSoc >= this.#limitSoc(time)) {
            return 0;
        }

        // What the panels give beyond the house, in steps of an ampere, from 6 A.
        const solar = () : number => {
            const surplus = this.#pvPower(time) - this.#housePower(time);
            return surplus >= 1400 ? Math.min(CHARGER_W, Math.floor(surplus / 230) * 230) : 0;
        };

        switch (this.#chargeMode(time)) {
            case 'now':
                return CHARGER_W;
            case 'pv':
                return solar();
            case 'smart':
                return this.#price(Math.floor(time / PRICE_SLOT) * PRICE_SLOT) <= SMART_PRICE_LIMIT ? CHARGER_W : solar();
            default:
                return 0;
        }
    }

    // ---- A day of energy (DM-10, DM-11) ------------------------------------------------------------

    /** The day's series, from its midnight: worked out once per day and per command. */
    #day(time: number, depth = 1) : DaySeries {
        const { midnight, dayIndex } = localTimeOf(time);
        const key = `${midnight}`;
        const cached = this.#series.get(key);
        if (cached) {
            return cached;
        }

        // The battery and the car start where yesterday left them, worked out from a guess the day before.
        const yesterday = depth > 0 ? this.#day(midnight - HOUR, depth - 1) : undefined;
        let battery = yesterday ? yesterday.batterySoc[STEPS - 1]! : 15 + 30 * random(this.#seed, 'battery', dayIndex);
        let car = yesterday ? yesterday.carSoc[STEPS - 1]! : 50 + 30 * random(this.#seed, 'car', dayIndex);
        const series: DaySeries = {
            batterySoc: new Float64Array(STEPS),
            carSoc: new Float64Array(STEPS),
            evPower: new Float64Array(STEPS),
            energy: Object.fromEntries(ENERGIES.map((name) => [name, new Float64Array(STEPS + 1)])) as Record<Energy, Float64Array>,
        };
        const hours = STEP / HOUR;

        for (let step = 0; step < STEPS; step++) {
            const at = midnight + step * STEP;
            if (!this.#carHome(at)) {
                // Driving: about 12 % of the battery over a working day away.
                car = Math.max(10, car - 0.1);
            }
            const pv = this.#pvPower(at);
            const house = this.#housePower(at);
            const ev = this.#evPower(at, car);
            const batteryPower = this.#batteryPower(pv - house - ev, battery);
            const grid = house + ev - pv + batteryPower;

            series.batterySoc[step] = battery;
            series.carSoc[step] = car;
            series.evPower[step] = ev;
            const add = (name: Energy, watts: number) : void => {
                series.energy[name]![step + 1] = series.energy[name]![step]! + watts * hours;
            };
            add('pv', pv);
            add('house', house + ev);
            add('gridImport', Math.max(0, grid));
            add('gridExport', Math.max(0, -grid));
            add('heatPump', this.#heatPumpPower(at));
            add('washer', this.#washPower(at));
            add('dishwasher', this.#dishwasherPower(at));
            add('fridge', this.#fridgePower(at));
            add('oven', this.#ovenPower(at));
            add('ev', ev);
            add('coffee', this.#lightPower(this.#lights.find((light) => light.id === 'coffee-machine')!, at));
            add('water', this.#waterFlow(at) * 60);
            add('gas', this.#gasFlow(at));

            battery = clamp(battery + (batteryPower * hours * (batteryPower > 0 ? 0.95 : 1)) / BATTERY_WH * 100, 10, 100);
            car = clamp(car + (ev * hours * 0.92) / CAR_WH * 100, 10, 100);
        }
        if (this.#series.size > 24) {
            this.#series.clear();
        }
        this.#series.set(key, series);

        return series;
    }

    /** What the battery takes (above 0) or gives, for a surplus of `surplus` W, as full as `soc`. */
    #batteryPower(surplus: number, soc: number) : number {
        if (surplus > 0) {
            return soc >= 100 ? 0 : Math.min(surplus, soc > 95 ? BATTERY_W * 0.3 : BATTERY_W);
        }

        return soc <= 10 ? 0 : Math.max(surplus, -BATTERY_W);
    }

    #step(time: number) : { series: DaySeries; step: number; into: number } {
        const series = this.#day(time);
        const { midnight } = localTimeOf(time);
        const step = clamp(Math.floor((time - midnight) / STEP), 0, STEPS - 1);

        return { series, step, into: (time - midnight - step * STEP) / HOUR };
    }

    /** The battery's power now (W, above 0 charging), and its charge. */
    #battery(time: number) : { power: number; soc: number } {
        const { series, step } = this.#step(time);
        const soc = series.batterySoc[step]!;
        const ev = series.evPower[step]!;

        return { power: this.#batteryPower(this.#pvPower(time) - this.#housePower(time) - ev, soc), soc };
    }

    /** The car's charging power, W: by the step, as the car's charge is. */
    #evAt(time: number) : number {
        const { series, step } = this.#step(time);

        return series.evPower[step]!;
    }

    #grid(time: number) : number {
        return this.#housePower(time) + this.#evAt(time) - this.#pvPower(time) + this.#battery(time).power;
    }

    /** Energy since midnight, kWh: the steps' sum, and the current step so far at the power now. */
    #energyToday(name: Energy, time: number, power: (time: number) => number) : number {
        const { series, step, into } = this.#step(time);

        return (series.energy[name]![step]! + power(time) * into) / 1000;
    }

    // ---- Water and gas (DM-11) ---------------------------------------------------------------------

    /** l/min. */
    #waterFlow(time: number) : number {
        const wash = this.#washMinute(time);
        const filling = wash !== undefined && ((wash >= 0 && wash < 5) || (wash >= 60 && wash < 65));
        const pump = this.#lights.find((light) => light.id === 'garden-pump')!;

        return (this.#showering(time) ? 9 : 0) + (filling ? 12 : 0) + (this.#isOn(pump, time) ? 15 : 0);
    }

    /** m³/h: the hot water at shower time, the hob at dinner. */
    #gasFlow(time: number) : number {
        return (this.#showering(time) ? 1.2 : 0) + (this.#cooking(time) ? 0.4 : 0);
    }

    // ---- Prices (DM-12) ----------------------------------------------------------------------------

    /** The price of the 15-minute slot starting at `slot`, EUR/kWh. */
    #price(slot: number) : number {
        const { dayIndex, hour } = localTimeOf(slot);
        const evening = Math.exp(-(((hour - 19) / 1.8) ** 2));
        const night = Math.exp(-(((hour - 3) / 2) ** 2));
        const sunny = clearness(rawWeatherAt(this.#seed, atMinute(slot, 13 * 60)).cloud);
        const noon = Math.exp(-(((hour - 13) / 2.5) ** 2)) * sunny;

        return round(0.24 + 0.11 * evening - 0.06 * night - 0.09 * noon + 0.02 * (random(this.#seed, 'price', dayIndex, Math.floor(hour * 4)) - 0.5), 4);
    }

    /** The slots whose prices are known at `time`: today's, and tomorrow's once published at 13:00. */
    #priceSlots(time: number) : readonly PriceSlot[] {
        const { midnight, hour } = localTimeOf(time);
        const key = `${midnight}:${hour >= 13}`;
        const cached = this.#prices.get(key);
        if (cached) {
            return cached;
        }

        const end = localTimeOf(midnight + (hour >= 13 ? 2 : 1) * DAY + HOUR).midnight;
        const slots: PriceSlot[] = [];

        for (let start = midnight; start < end; start += PRICE_SLOT) {
            slots.push({ start, end: start + PRICE_SLOT, value: this.#price(start) });
        }

        if (this.#prices.size > 4) {
            this.#prices.clear();
        }
        this.#prices.set(key, slots);

        return slots;
    }

    // ---- Air (DM-12) -------------------------------------------------------------------------------

    #co2(room: 'living' | 'bedroom', time: number) : number {
        const { minute, weekday } = localTimeOf(time);
        const noise = 25 * smooth(this.#seed, `co2-${room}`, time / (8 * MINUTE));
        if (room === 'bedroom') {
            const sinceBed = minute >= 23 * 60 ? minute - 23 * 60 : minute < 7 * 60 ? minute + 60 : -1;
            const night = sinceBed >= 0 ? 500 + (sinceBed / 480) * 900 : 0;
            const airing = minute >= 7 * 60 && minute < 9 * 60 ? 1400 * Math.exp(-(minute - 7 * 60) / 25) : 0;
            return Math.max(430, night, airing) + noise;
        }
        const home = (weekday === 0 || weekday === 6) && minute >= 10 * 60 ? 300 : 0;
        const evening = minute >= 18 * 60 && minute < 23 * 60 ? 550 : 0;

        return 430 + Math.max(home, evening) + (this.#cooking(time) ? 150 : 0) + noise;
    }

    #pm25(room: 'living' | 'bedroom', time: number) : number {
        const cooking = room === 'living' && this.#cooking(time) ? 22 * Math.sin(Math.PI * ((localTimeOf(time).minute - 18 * 60) / 60)) : 0;

        return Math.max(0.5, 3 + cooking + 1.2 * smooth(this.#seed, `pm-${room}`, time / (10 * MINUTE)));
    }

    #tvoc(room: 'living' | 'bedroom', time: number) : number {
        return Math.max(50, 200 + (room === 'living' && this.#cooking(time) ? 260 : 0) + 40 * smooth(this.#seed, `voc-${room}`, time / (12 * MINUTE)));
    }

    #air(room: 'living' | 'bedroom', temperature: (time: number) => number, humidity: (time: number) => number) : Record<string, DemoValue> {
        const co2 = (time: number) : number => this.#co2(room, time);
        const pm25 = (time: number) : number => this.#pm25(room, time);
        const tvoc = (time: number) : number => this.#tvoc(room, time);

        return {
            co2: number('CO₂', 'ppm', co2, 0),
            pm25: number('PM2.5', 'µg/m³', pm25, 1),
            tvoc_ppb: number('VOC', 'ppb', tvoc, 0),
            temperature: number('Temperature', '°C', temperature),
            humidity: number('Humidity', '%', humidity, 0),
        };
    }

    // ---- Openings (DM-12) --------------------------------------------------------------------------

    /** Open for a minute now and then, by the half hour's draw, and as a routine. */
    #opening(key: string, time: number, routine: readonly (readonly [number, number])[], chance: number, from = 0, to = 24 * 60) : boolean {
        const { minute, dayIndex } = localTimeOf(time);
        if (routine.some(([start, end]) => minute >= start && minute < end)) {
            return true;
        }
        const block = Math.floor(minute / 30);
        const at = block * 30 + Math.floor(random(this.#seed, key, dayIndex, block, 'minute') * 28);

        return minute >= from && minute < to && random(this.#seed, key, dayIndex, block) < chance && minute >= at && minute < at + 2;
    }

    #carTimes(time: number) : readonly (readonly [number, number])[] {
        const { dayIndex, weekday } = localTimeOf(time);
        if (weekday < 1 || weekday > 5) {
            return [];
        }
        const leaves = 7 * 60 + 40 + Math.round(random(this.#seed, 'leave', dayIndex) * 20 - 10);
        const arrives = 17 * 60 + 55 + Math.round(random(this.#seed, 'arrive', dayIndex) * 40 - 20);

        return [[leaves - 2, leaves], [arrives, arrives + 2]];
    }

    // ---- The devices -------------------------------------------------------------------------------

    #build() : DemoDevice[] {
        const rawAt = (time: number) => rawWeatherAt(this.#seed, time);
        const living = (time: number) : number => this.#livingTemperature(time);
        const heating = (time: number) : boolean => this.#heatingSeason(time);
        const energy = this.#energyToday.bind(this);
        const devices: DemoDevice[] = [];

        // Lights and plugs (DM-7).
        for (const light of this.#lights) {
            const values: Record<string, DemoValue> = {
                switch: { label: 'Switch', gives: { kind: 'onOff' }, read: (time) => (this.#isOn(light, time) ? 'on' : 'off') },
            };
            if (light.level !== undefined) {
                values.level = { label: 'Level', gives: { kind: 'level', unit: '%' }, read: (time) => this.#level(light, time) };
            }
            if (light.colors !== undefined) {
                values.colorTemperature = { label: 'White tone', gives: { kind: 'number', unit: 'K' }, read: (time) => this.#override(`white:${light.id}`, time) ?? DEFAULT_WHITE };
                values.colorMode = { label: 'Color mode', gives: { kind: 'text' }, read: (time) => this.#override(`colorMode:${light.id}`, time) ?? 'CT' };
            }
            if (light.colors === 'full') {
                values.color = { label: 'Color', gives: { kind: 'text' }, read: (time) => this.#override(`color:${light.id}`, time) ?? DEFAULT_COLOR };
            }
            if (light.kind === 'Plug') {
                values.power = number('Power', 'W', (time) => this.#lightPower(light, time), 0);
            }
            if (light.id === 'coffee-machine') {
                values.energyToday = number('Energy today', 'kWh', (time) => energy('coffee', time, (at) => this.#lightPower(light, at)), 2);
            }
            devices.push({
                id: light.id,
                label: light.label,
                room: light.room,
                kind: light.kind,
                ...(light.kind !== 'Plug' ? { role: 'light' as const } : {}),
                values,
                commands: [...SWITCHING, ...(light.level !== undefined ? [SET_LEVEL] : []), ...(light.colors !== undefined ? [SET_COLOR_TEMPERATURE] : []), ...(light.colors === 'full' ? [SET_COLOR] : []), REFRESH],
                ...(light.id === 'broken-plug' ? { fails: true } : {}),
            });
        }

        // The thermostat (DM-9), and the rooms' climate (DM-8).
        devices.push({
            id: 'thermostat',
            label: 'Thermostat',
            room: 'Living room',
            kind: 'Thermostat',
            role: 'thermostat',
            values: {
                temperature: number('Temperature', '°C', living),
                setpoint: number('Set point', '°C', (time) => this.#setpoint(time)),
                mode: text('Mode', (time) => this.#mode(time)),
                state: text('State', (time) => this.#thermostatState(time)),
                humidity: number('Humidity', '%', (time) => 45 + 5 * smooth(this.#seed, 'living-humidity', time / HOUR), 0),
            },
            commands: [
                { name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit: '°C', min: 5, max: 30, step: 0.5 } },
                { name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values: THERMOSTAT_MODES } },
                REFRESH,
            ],
        });
        const room = (id: string, label: string, roomName: string, temperature: (time: number) => number, humidity: (time: number) => number) : void => {
            devices.push({
                id,
                label,
                room: roomName,
                kind: 'Climate sensor',
                values: { temperature: number('Temperature', '°C', temperature), humidity: number('Humidity', '%', humidity, 0) },
                commands: [REFRESH],
            });
        };
        const afterShower = (time: number) : number => {
            const end = atMinute(time, 7 * 60 + 20);
            return this.#showering(time) ? 85 : time > end ? 30 * Math.exp(-(time - end) / (30 * MINUTE)) : 0;
        };
        room('kitchen-sensor', 'Kitchen sensor', 'Kitchen', (time) => living(time) - 0.3 + (this.#cooking(time) ? 1.2 : 0), (time) => 50 + (this.#cooking(time) ? 10 : 0) + 3 * smooth(this.#seed, 'kitchen-humidity', time / HOUR));
        room('bedroom-sensor', 'Bedroom sensor', 'Bedroom', (time) => living(time) - (heating(time) ? 2 : 0.5), (time) => 50 + 4 * smooth(this.#seed, 'bedroom-humidity', time / HOUR));
        room('office-sensor', 'Office sensor', 'Office', (time) => living(time) - 0.6, (time) => 45 + 3 * smooth(this.#seed, 'office-humidity', time / HOUR));
        room('bathroom-sensor', 'Bathroom sensor', 'Bathroom', (time) => living(time) + 0.8 + (this.#showering(time) ? 2 : 0), (time) => Math.max(55, afterShower(time) > 80 ? 85 : 55 + afterShower(time)));
        room('garage-sensor', 'Garage sensor', 'Garage', (time) => clamp(this.#outside(time - 3 * HOUR) + 4, 2, 30), (time) => rawAt(time).humidity);

        // Energy (DM-10): one meter for the solar tile's six quantities, and the day's totals.
        devices.push({
            id: 'energy',
            label: 'Energy',
            room: 'Garage',
            kind: 'Energy meter',
            values: {
                pv: number('Solar power', 'W', (time) => this.#pvPower(time), 0),
                house: number('House power', 'W', (time) => this.#housePower(time) + this.#evAt(time), 0),
                grid: number('Grid power', 'W', (time) => this.#grid(time), 0),
                // As evcc and the solar tile give it: above 0 out of the battery (`|| 0`: not -0).
                batteryPower: number('Battery power', 'W', (time) => -this.#battery(time).power || 0, 0),
                batterySoc: number('Battery level', '%', (time) => this.#battery(time).soc, 0),
                gridVoltage: number('Grid voltage', 'V', (time) => 230 + 4 * smooth(this.#seed, 'voltage', time / (5 * MINUTE)), 1),
                pvToday: number('Solar today', 'kWh', (time) => energy('pv', time, (at) => this.#pvPower(at)), 2),
                houseToday: number('House today', 'kWh', (time) => energy('house', time, (at) => this.#housePower(at) + this.#evAt(at)), 2),
                gridImportToday: number('From the grid today', 'kWh', (time) => energy('gridImport', time, (at) => Math.max(0, this.#grid(at))), 2),
                gridExportToday: number('To the grid today', 'kWh', (time) => energy('gridExport', time, (at) => Math.max(0, -this.#grid(at))), 2),
            },
            commands: [REFRESH],
        });

        // Power meters (DM-11).
        const meter = (id: string, label: string, roomName: string, name: Energy, power: (time: number) => number, extra: Record<string, DemoValue> = {}) : void => {
            devices.push({
                id,
                label,
                room: roomName,
                kind: 'Power meter',
                values: { power: number('Power', 'W', power, 0), energyToday: number('Energy today', 'kWh', (time) => energy(name, time, power), 2), ...extra },
                commands: [REFRESH],
            });
        };
        meter('heat-pump', 'Heat pump', 'Garage', 'heatPump', (time) => this.#heatPumpPower(time));
        meter('washing-machine', 'Washing machine', 'Bathroom', 'washer', (time) => this.#washPower(time), {
            state: text('State', (time) => this.#washState(time)),
            remaining: number('Minutes left', 'min', (time) => {
                const minute = this.#washMinute(time);
                return minute === undefined || minute >= 105 ? 0 : 105 - minute;
            }, 0),
        });
        meter('dishwasher', 'Dishwasher', 'Kitchen', 'dishwasher', (time) => this.#dishwasherPower(time));
        meter('fridge', 'Fridge', 'Kitchen', 'fridge', (time) => this.#fridgePower(time));
        meter('oven', 'Oven', 'Kitchen', 'oven', (time) => this.#ovenPower(time));

        // The car's charger (DM-12).
        devices.push({
            id: 'ev-charger',
            label: 'Car charger',
            room: 'Garage',
            kind: 'Charger',
            values: {
                mode: text('Mode', (time) => this.#chargeMode(time)),
                power: number('Charging power', 'W', (time) => this.#evAt(time), 0),
                energyToday: number('Charged today', 'kWh', (time) => energy('ev', time, (at) => this.#evAt(at)), 2),
                soc: number('Car battery', '%', (time) => this.#step(time).series.carSoc[this.#step(time).step]!, 0),
                range: number('Range', 'km', (time) => this.#step(time).series.carSoc[this.#step(time).step]! * 4.5, 0),
                limitSoc: number('Charge limit', '%', (time) => this.#limitSoc(time), 0),
                connected: text('Car', (time) => (this.#carHome(time) ? 'connected' : 'away')),
            },
            commands: [
                { name: 'mode', label: 'Charge mode', argument: { kind: 'text', values: CHARGE_MODES } },
                { name: 'limitsoc', label: 'Charge limit', argument: { kind: 'number', unit: '%', ...LIMIT_SOC } },
                REFRESH,
            ],
        });

        // Water and gas (DM-11).
        const total = (base: number, perDay: number, name: Energy, scale: number) => (time: number) : number => {
            const { dayIndex } = localTimeOf(time);
            const { series, step } = this.#step(time);
            return base + (dayIndex - 20_000) * perDay + series.energy[name]![step]! / scale;
        };
        devices.push({
            id: 'water-meter',
            label: 'Water meter',
            room: 'Garage',
            kind: 'Water meter',
            values: { total: number('Total', 'm³', total(412.3, 0.26, 'water', 1000), 3), flow: number('Flow', 'l/min', (time) => this.#waterFlow(time), 1) },
            commands: [REFRESH],
        });
        devices.push({
            id: 'gas-meter',
            label: 'Gas meter',
            room: 'Garage',
            kind: 'Gas meter',
            values: { total: number('Total', 'm³', total(3150, 1.1, 'gas', 1), 3), flow: number('Flow', 'm³/h', (time) => this.#gasFlow(time), 2) },
            commands: [REFRESH],
        });

        // Air (DM-12).
        devices.push({
            id: 'living-air',
            label: 'Living room air',
            room: 'Living room',
            kind: 'Air quality sensor',
            values: this.#air('living', living, (time) => 45 + 5 * smooth(this.#seed, 'living-humidity', time / HOUR)),
            commands: [REFRESH],
        });
        devices.push({
            id: 'bedroom-air',
            label: 'Bedroom air',
            room: 'Bedroom',
            kind: 'Air quality sensor',
            values: this.#air('bedroom', (time) => living(time) - (heating(time) ? 2 : 0.5), (time) => 50 + 4 * smooth(this.#seed, 'bedroom-humidity', time / HOUR)),
            commands: [REFRESH],
        });

        // The weather station (DM-12) and the weather service (DM-13). The day's lowest and highest so
        // far: a reading every 10 minutes since midnight, and the one now.
        const ofToday = (pick: (...values: number[]) => number, read: (time: number) => number) => (time: number) : number => {
            const values = [read(time)];
            for (let at = localTimeOf(time).midnight; at < time; at += 10 * MINUTE) {
                values.push(read(at));
            }

            return pick(...values);
        };

        devices.push({
            id: 'weather-station',
            label: 'Weather station',
            room: 'Garden',
            kind: 'Weather station',
            values: {
                temperature: number('Temperature', '°C', (time) => rawAt(time).temperature),
                lowestToday: number('Lowest today', '°C', ofToday(Math.min, (time) => rawAt(time).temperature)),
                highestToday: number('Highest today', '°C', ofToday(Math.max, (time) => rawAt(time).temperature)),
                humidity: number('Humidity', '%', (time) => rawAt(time).humidity, 0),
                pressure: number('Pressure', 'hPa', (time) => rawAt(time).pressure, 0),
                wind: number('Wind', 'km/h', (time) => rawAt(time).wind * 3.6, 0),
                gust: number('Gusts', 'km/h', (time) => rawAt(time).gust * 3.6, 0),
                highestGustToday: number('Highest gust today', 'km/h', ofToday(Math.max, (time) => rawAt(time).gust * 3.6), 0),
                windDirection: number('Wind direction', '°', (time) => rawAt(time).windDirection, 0),
                rainRate: number('Rain', 'mm/h', (time) => rawAt(time).precipitation),
                rainToday: number('Rain today', 'mm', (time) => {
                    const { midnight } = localTimeOf(time);
                    let total = 0;
                    for (let at = midnight; at < time; at += 10 * MINUTE) {
                        total += rawAt(at).precipitation * (Math.min(10 * MINUTE, time - at) / HOUR);
                    }
                    return total;
                }),
                uv: number('UV index', undefined, (time) => Math.max(0, Math.sin(sunElevation(time) * (Math.PI / 180))) * 8 * (1 - 0.6 * rawAt(time).cloud)),
                solarRadiation: number('Sunlight', 'W/m²', (time) => radiationOf(rawAt(time)), 0),
            },
            commands: [REFRESH],
        });
        const weatherValues: Record<string, DemoValue> = {
            forecast: { label: 'Forecast', gives: { kind: 'forecast' }, read: (time) => this.forecast(time) },
            // The rain of the past two hours, drawn (radar-tile.md RD-2), for the radar tile.
            radar: { label: 'Radar', gives: { kind: 'radar' }, read: (time) => demoRadar(time) },
        };
        for (const [name, spec] of Object.entries(CURRENT_VALUES)) {
            const gives = spec.gives(unitsOf('metric'));
            weatherValues[name] = {
                label: spec.label,
                gives,
                read: (time) => spec.read(currentRecord(this.#seed, time), 'metric', TIME_ZONE),
            };
        }
        devices.push({ id: 'weather', label: 'Weather', room: 'Garden', kind: 'Weather service', values: weatherValues, commands: [REFRESH] });

        // Prices (DM-12), read as the Tilez energy prices driver reads them (public-services SV-17): the
        // prices as a history (one reading at each slot's start, one at the last slot's end, as
        // EVCC's, EV-10), or one of them, over a window. Tomorrow's give nothing before 13:00.
        const prices = (label: string, read: TariffRead, window: PriceWindow) : DemoValue => ({
            label,
            gives: { kind: read === 'rates' ? 'history' : 'number', unit: 'EUR/kWh' },
            read: (time) => {
                const readings = priceReadings(this.#priceSlots(time), read, window, time);
                if (read === 'rates') {
                    return readings;
                }

                const value = readings[0]?.value;
                return typeof value === 'number' ? round(value, 4) : undefined;
            },
        });
        devices.push({
            id: 'energy-prices',
            label: 'Energy prices',
            room: 'Garage',
            kind: 'Tariff',
            values: {
                now: prices('Price now', 'current', 'toCome'),
                next: prices('Next price', 'next', 'toCome'),
                lowest: prices('Lowest to come', 'lowest', 'toCome'),
                highest: prices('Highest to come', 'highest', 'toCome'),
                average: prices('Average to come', 'average', 'toCome'),
                toCome: prices('Prices to come', 'rates', 'toCome'),
                today: prices('Prices today', 'rates', 'today'),
                lowestToday: prices('Lowest today', 'lowest', 'today'),
                highestToday: prices('Highest today', 'highest', 'today'),
                averageToday: prices('Average today', 'average', 'today'),
                tomorrow: prices('Prices tomorrow', 'rates', 'tomorrow'),
                lowestTomorrow: prices('Lowest tomorrow', 'lowest', 'tomorrow'),
                highestTomorrow: prices('Highest tomorrow', 'highest', 'tomorrow'),
                averageTomorrow: prices('Average tomorrow', 'average', 'tomorrow'),
                todayAndTomorrow: prices('Prices today and tomorrow', 'rates', 'todayAndTomorrow'),
            },
            commands: [REFRESH],
        });

        // A camera's still picture, for the image tile (image-tile.md IM-9): a photo in the
        // app's own files, the same all day.
        devices.push({
            id: 'garden-camera',
            label: 'Garden camera',
            room: 'Garden',
            kind: 'Camera',
            values: { snapshot: { label: 'Snapshot', gives: { kind: 'image' }, read: () => GARDEN_CAMERA_PICTURE } },
            commands: [REFRESH],
        });

        // Openings and a doorbell (DM-12).
        devices.push({
            id: 'front-door',
            label: 'Front door',
            room: 'Living room',
            kind: 'Contact sensor',
            values: { contact: text('Door', (time) => (this.#opening('front-door', time, this.#carTimes(time), 0.25, 8 * 60, 21 * 60) ? 'open' : 'closed')) },
            commands: [REFRESH],
        });
        devices.push({
            id: 'garage-door',
            label: 'Garage door',
            room: 'Garage',
            kind: 'Contact sensor',
            values: { contact: text('Door', (time) => (this.#opening('garage-door', time, this.#carTimes(time), 0, 0, 0) ? 'open' : 'closed')) },
            commands: [REFRESH],
        });
        devices.push({
            id: 'garden-motion',
            label: 'Garden motion',
            room: 'Garden',
            kind: 'Motion sensor',
            values: { motion: text('Motion', (time) => (this.#opening('garden-motion', time, [], 0.12) ? 'active' : 'inactive')) },
            commands: [REFRESH],
        });
        devices.push({
            id: 'doorbell',
            label: 'Doorbell',
            room: 'Living room',
            kind: 'Button',
            values: {
                pushed: number('Button', undefined, () => 1, 0),
                lastPushed: text('Last pushed', (time) => {
                    const pushed = this.#overrides.get('doorbell');
                    return pushed && typeof pushed.value === 'number' && pushed.value <= time + this.#tolerance ? clock(pushed.value) : 'never';
                }),
            },
            commands: [{ name: 'push', label: 'Push' }, REFRESH],
        });

        return devices;
    }
}

import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import {
    DEFAULT_SETPOINT_RANGE,
    SETPOINT_COLORS,
    apartRanges,
    byValuesOf,
    modeChoicesOf,
    modeKindOf,
    modeLabel,
    modeNameOf,
    sendingNamesOf,
    sendingOrder,
    sentReadings,
    separateData,
    setpointRange,
    setpointsFor,
    sourceNamesOf,
    startingSetpoint,
    stateIconOf,
    stateOfValue,
    stepSetpoint,
    thermostatData,
    thermostatTileContent,
    type ThermostatTile,
} from '../../../src/tiles/thermostat/thermostat_tile.ts';

describe('a value set through another source (thermostat-tile.md TV-14)', () => {
    const optionsOf = (options: Record<string, unknown>) => (TileSchema.parse({ id: 't', type: 'thermostat', layout: { x: 1, y: 1, width: 1, height: 1 }, options }) as ThermostatTile).options;

    it('goes to that one, and is still read from its own', () => {
        const options = optionsOf({ temperature: { source: 't' }, setpoint: { source: 'h', through: 'put' }, cooling: { source: 'c' }, mode: { source: 'm', through: 'put-mode' } });

        expect(sendingNamesOf(options)).toEqual({ setpoint: 'put', cooling: 'c', mode: 'put-mode' });
        expect(sourceNamesOf(options)).toMatchObject({ setpoint: 'h', cooling: 'c', mode: 'm' });
    });

    it('goes to the one device a thermostat is', () => {
        expect(sendingNamesOf(optionsOf({ source: 'hall' }))).toEqual({ setpoint: 'hall', mode: 'hall' });
    });
});

describe('thermostat set-point picker (docs/specs/tiles.md §5)', () => {
    it('steps by 0.5 from 15 to 30, on a step, and no further', () => {
        expect(DEFAULT_SETPOINT_RANGE).toEqual({ min: 15, max: 30, step: 0.5 });
        expect(stepSetpoint(21, 1)).toBe(21.5);
        expect(stepSetpoint(21, -3)).toBe(19.5);
        expect(stepSetpoint(21.3, 0)).toBe(21.5);
        expect(stepSetpoint(29.5, 3)).toBe(30);
        expect(stepSetpoint(15, -1)).toBe(15);
    });

    it('starts at the set point, else the temperature, else 20, on its nearest step', () => {
        expect(startingSetpoint(21.5, 23)).toBe(21.5);
        expect(startingSetpoint(21.2, 23)).toBe(21);
        expect(startingSetpoint(null, 22.7)).toBe(22.5);
        expect(startingSetpoint(null, null)).toBe(20);
        expect(startingSetpoint(35, null)).toBe(30);
    });

    it("takes its range and step from the set-point command's argument, each where it gives one (device-roles.md TH-3)", () => {
        expect(setpointRange({ kind: 'number', unit: '°C', min: 0, max: 30, step: 0.5 })).toEqual({ min: 0, max: 30, step: 0.5 });
        expect(setpointRange({ kind: 'number', min: 5, max: 30 })).toEqual({ min: 5, max: 30, step: 0.5 });
        expect(setpointRange(undefined)).toEqual(DEFAULT_SETPOINT_RANGE);
        // In Fahrenheit, without a range: 59 to 86 in whole degrees; a range the wrong way round is none.
        expect(setpointRange({ kind: 'number', unit: '°F' })).toEqual({ min: 59, max: 86, step: 1 });
        expect(setpointRange({ kind: 'number', min: 30, max: 10, step: 0 })).toEqual(DEFAULT_SETPOINT_RANGE);

        const fine = { min: 5, max: 30, step: 0.1 };
        expect(stepSetpoint(21.2, 1, fine)).toBe(21.3);
        expect(stepSetpoint(5.05, -2, fine)).toBe(5);
        expect(startingSetpoint(null, 3, fine)).toBe(5);
    });
});

describe('thermostat: a thermostat or separate values (device-roles.md TH-1, TH-2)', () => {
    const tileOf = (options: Record<string, unknown> = {}) => TileSchema.parse({ type: 'thermostat', layout: { x: 1, y: 1, width: 4, height: 4 }, options }) as ThermostatTile;

    it('reads a thermostat whole: its temperature, set point, mode and state', () => {
        expect(thermostatData([{ value: { temperature: 22.4, setpoint: 21, mode: 'heat', state: 'heating', unit: '°C' } }])).toEqual({ temperature: 22.4, setpoint: 21, mode: 'heat', state: 'heating' });
        expect(thermostatData([{ value: { temperature: 22.4, state: 'boiling' } }])).toEqual({ temperature: 22.4, setpoint: null });
        expect(thermostatData([{ value: 21 }])).toEqual({ temperature: null, setpoint: null });
        const byValues = byValuesOf(tileOf({ temperature: { source: 't' }, setpoint: { source: 's' } }).options)!;
        expect(separateData(byValues, { temperature: [{ value: 22.4 }], setpoint: [{ value: '21.5' }], mode: [{ value: 'eco' }] })).toEqual({ temperature: 22.4, setpoint: 21.5, mode: 'eco' });
        expect(separateData(byValues, { temperature: [{ value: 22.4 }], setpoint: null })).toEqual({ temperature: 22.4, setpoint: null });
    });

    it('shows a flame while it heats, and the set point alone on its line', () => {
        const flame = { prefix: 'fas', iconName: 'fire', icon: [384, 512, [], '', 'M0 0'] } as never;
        const content = thermostatTileContent(tileOf(), { temperature: 22.4, setpoint: 21, mode: 'heat', state: 'heating' }, 'en', '#ffffff', 'ticks', { stateIcon: flame });
        expect(content).toMatchObject({ numberText: '22.4', gauge: { secondaryText: '21.0°', icon: flame, iconColor: '#ff8a3d' } });
        // At rest in heat mode: the flame in gray; nothing known: no icon.
        expect(thermostatTileContent(tileOf(), { temperature: 22.4, setpoint: 21, mode: 'heat', state: 'idle' }, 'en', '#ffffff', 'ticks', { stateIcon: flame }).gauge).toMatchObject({ icon: flame, iconColor: '#808080' });
        const unknown = thermostatTileContent(tileOf(), { temperature: 22.4, setpoint: 21 }, 'en', '#ffffff', 'ticks', { stateIcon: flame });
        expect(unknown.gauge?.icon).toBeUndefined();
        // Separate values keep their unit, none by default, and their own formats.
        const separate = thermostatTileContent(tileOf({ temperature: { source: 't' }, setpoint: { source: 's', numberFormat: '0.#' } }), { temperature: 22.4, setpoint: 21 }, 'en');
        expect(separate.gauge?.secondaryText).toBe('21');
    });

    it('shows what it is doing with an icon, in color while it heats or cools, gray at rest (TH-2, thermostat-tile.md TV-9)', () => {
        const flame = (color: string) => ({ name: 'fire', color });
        const snowflake = (color: string) => ({ name: 'snowflake', color });
        expect(stateIconOf('heat', 'idle')).toEqual(flame('#808080'));
        expect(stateIconOf('heat', 'heating')).toEqual(flame('#ff8a3d'));
        expect(stateIconOf('cool', 'idle')).toEqual(snowflake('#808080'));
        expect(stateIconOf('cool', 'cooling')).toEqual(snowflake('#4fb3ff'));
        expect(stateIconOf('auto', 'idle')).toEqual({ name: 'circle-pause', color: '#808080' });
        expect(stateIconOf('auto', undefined)).toBeUndefined();
        expect(stateIconOf(undefined, 'idle')).toEqual({ name: 'circle-pause', color: '#808080' });
        expect(stateIconOf('auto', 'cooling')).toEqual(snowflake('#4fb3ff'));
        expect(stateIconOf('auto', 'heating')).toEqual(flame('#ff8a3d'));
        // Hubitat's emergency heat is heat; off, or no mode and no state, shows nothing.
        expect(stateIconOf('emergency heat', undefined)).toEqual(flame('#808080'));
        expect(stateIconOf('off', 'off')).toBeUndefined();
        expect(stateIconOf('off', 'idle')).toBeUndefined();
        expect(stateIconOf(undefined, undefined)).toBeUndefined();
    });

    it('shows no set point while the thermostat is off (thermostat-tile.md TV-8)', () => {
        const off = thermostatTileContent(tileOf(), { temperature: 22.4, setpoint: 21, mode: 'off', state: 'off' }, 'en');

        expect(off.gauge?.secondaryText).toBeUndefined();
        expect(off.gauge?.secondaryValue).toBeNull();
    });

    it('names a mode its command leaves unnamed as the device does', () => {
        expect(modeLabel('emergency heat')).toBe('Emergency heat');
        expect(modeLabel('fan_only')).toBe('Fan only');
    });

    it('names the mode on the dial as the card does (thermostat-tile.md TV-9)', () => {
        const allowed = [{ is: 'auto', value: 'heat_cool' }, { is: 'heat', name: 'Warm' }] as const;

        expect(modeNameOf(allowed, [], 'heat_cool')).toBe('Auto');
        expect(modeNameOf(allowed, [], 'heat')).toBe('Warm');
        expect(modeNameOf(allowed, [], 'dry')).toBe('Dry');
        expect(modeNameOf([], [{ value: 'eco', label: 'Saving' }], 'eco')).toBe('Saving');
        expect(modeNameOf([], [], 'heat')).toBe('Heat');
        expect(modeNameOf(allowed, [], undefined)).toBeUndefined();

        const content = thermostatTileContent(tileOf(), { temperature: 22.4, setpoint: 21, mode: 'off' }, 'en', '#ffffff', 'ticks', { modeName: 'Off' });
        expect(content.gauge).toMatchObject({ status: 'Off' });
        expect(content.gauge?.icon).toBeUndefined();
    });
});

describe('thermostat: what a command shows at once (device-roles.md TH-4)', () => {
    const readings = [{ value: { temperature: 20.5, setpoint: 21, mode: 'heat', state: 'heating' } }];

    it('changes a thermostat’s set point in its record, keeping the rest', () => {
        expect(sentReadings(readings, true, 'setpoint', 22)).toEqual([{ value: { temperature: 20.5, setpoint: 22, mode: 'heat', state: 'heating' } }]);
    });

    it('forgets what it was doing with a new mode, so that the icon follows the mode at once', () => {
        const [sent] = sentReadings(readings, true, 'mode', 'cool');

        expect(sent?.value).toEqual({ temperature: 20.5, setpoint: 21, mode: 'cool' });
        expect(stateIconOf('cool', undefined)?.name).toBe(stateIconOf('cool', 'idle')?.name);
    });

    it('is the value alone for separate values', () => {
        expect(sentReadings([{ value: 'heat' }], false, 'mode', 'cool')).toEqual([{ value: 'cool' }]);
    });
});

describe('thermostat: gauge styles (docs/specs/gauge-styles.md, QG-4)', () => {
    it('draws its dial in the tile style\'s gauge style, its set point marked on the scale unless the look says not', () => {
        const parse = (gauge: Record<string, unknown> = {}) => TileSchema.parse({ type: 'thermostat', layout: { x: 1, y: 1, width: 4, height: 4 }, options: { temperature: { source: 't' }, setpoint: { source: 's' }, gauge } }) as ThermostatTile;

        const content = thermostatTileContent(parse(), { temperature: 22.4, setpoint: 21.5 }, 'en', '#ffffff', 'needle');
        expect(content.gauge).toMatchObject({ style: 'needle', value: 22.4, secondaryValue: 21.5, marksSecond: true, secondaryText: '21.5' });
        expect(thermostatTileContent(parse({ look: { markSecond: false } }), { temperature: 22.4, setpoint: 21.5 }, 'en').gauge).toMatchObject({ style: 'ticks', marksSecond: false });
    });
});

describe('thermostat from separate values (docs/specs/thermostat-tile.md)', () => {
    const pump = (extra: Record<string, unknown> = {}) => TileSchema.parse({
        type: 'thermostat',
        layout: { x: 1, y: 1, width: 4, height: 4 },
        options: {
            temperature: { source: 't' },
            setpoint: { source: 'h' },
            cooling: { source: 'c' },
            mode: { source: 'm', command: 'send', modes: [{ is: 'auto', value: 'heat_cool' }, { is: 'heat' }, { is: 'cool' }, { is: 'off' }] },
            state: { source: 'a' },
            ...extra,
        },
    }) as ThermostatTile;
    const data = { temperature: 21, setpoint: 20, cooling: 24 };

    it('reads each value from its own source (TV-1)', () => {
        const tile = pump();

        expect(sourceNamesOf(tile.options)).toEqual({ temperature: 't', setpoint: 'h', cooling: 'c', mode: 'm', state: 'a' });
        expect(separateData(byValuesOf(tile.options)!, { temperature: [{ value: 21 }], setpoint: [{ value: 20 }], cooling: [{ value: '24' }], mode: [{ value: 2 }], state: [{ value: 'Cooling' }] }))
            .toEqual({ temperature: 21, setpoint: 20, cooling: 24, mode: '2', state: 'cooling' });
    });

    it('knows what a mode is by the tile\'s list, else by its word (TV-4)', () => {
        expect(modeKindOf('2', [{ is: 'cool', value: 2 }])).toBe('cool');
        expect(modeKindOf('Schedule', [{ is: 'auto', value: 'schedule' }])).toBe('auto');
        expect(modeKindOf('HEAT', [])).toBe('heat');
        expect(modeKindOf('heat_cool', [])).toBe('auto');
        expect(modeKindOf('cool', [{ value: 'cool' }])).toBe('cool');
        expect(modeKindOf('dry', [])).toBe('other');
        expect(modeKindOf('schedule', [])).toBeUndefined();
        expect(modeKindOf(undefined, [])).toBeUndefined();
    });

    it('offers the allowed modes in their order, and shows one that is not allowed (TV-4)', () => {
        const { options } = pump();
        const allowed = byValuesOf(options)!.mode!.modes;

        // MQTT's `send` names no values.
        expect(modeChoicesOf(allowed, [], 'heat').map((choice) => [choice.value, choice.label, choice.isCurrent])).toEqual([['heat_cool', 'Auto', false], ['heat', 'Heat', true], ['cool', 'Cool', false], ['off', 'Off', false]]);
        expect(modeChoicesOf(allowed, [], 'dry').at(-1)).toEqual({ value: 'dry', label: 'Dry', isCurrent: true, isFixed: true });

        // Of a device that names its modes: no others than those, with its names; a number stays one.
        const values = [{ value: 'heat', label: 'Heating' }, { value: 'eco' }];
        expect(modeChoicesOf([{ is: 'cool' }, { value: 'heat' }], values, undefined)).toEqual([{ value: 'heat', label: 'Heating', isCurrent: false }]);
        expect(modeChoicesOf([{ is: 'heat', value: 1, name: 'Warm' }], [], undefined)).toEqual([{ value: 1, label: 'Warm', isCurrent: false }]);
        expect(modeChoicesOf([], values, 'eco').map((choice) => [choice.label, choice.isCurrent])).toEqual([['Heating', false], ['Eco', true]]);
        expect(modeChoicesOf([{ is: 'other' }], [], 'heat')).toEqual([]);
    });

    it('knows what it is doing by the usual words, its list, or on and off (TV-6)', () => {
        const plain = { onMeans: 'heating' as const, values: [] };

        expect(['heating', 'Cool', 'IDLE', 'fan', 'off'].map((value) => stateOfValue(value, plain))).toEqual(['heating', 'cooling', 'idle', 'fan', 'off']);
        expect(stateOfValue(3, { onMeans: 'heating', values: [{ value: 3, is: 'cooling' }] })).toBe('cooling');
        expect(stateOfValue('ON', { onMeans: 'cooling', values: [] })).toBe('cooling');
        expect(stateOfValue(false, plain)).toBe('idle');
        expect(stateOfValue(null, plain)).toBeUndefined();
        expect(stateIconOf('auto', 'fan')?.name).toBe('fan');
    });

    it('shows the set point the mode uses, both in auto only, and none while it is off (TV-8)', () => {
        const gaugeOf = (mode: string | undefined) => thermostatTileContent(pump(), { ...data, ...(mode === undefined ? {} : { mode }) }, 'en').gauge;

        expect(gaugeOf('heat')).toMatchObject({ secondaryText: '20.0', secondaryValue: 20, marksSecond: true });
        expect(gaugeOf('heat')?.more).toBeUndefined();
        expect(gaugeOf('cool')).toMatchObject({ secondaryText: '24.0', secondaryValue: 24 });

        // Without a mode, or with one it does not know, nothing says which.
        for (const mode of ['heat_cool', 'schedule', undefined]) {
            expect(gaugeOf(mode)).toMatchObject({ secondaryText: '20.0 – 24.0', secondaryValue: 20, secondaryMarkColor: SETPOINT_COLORS.setpoint, more: [{ value: 24, markColor: SETPOINT_COLORS.cooling }], marksSecond: true, marksMore: true });
        }

        for (const mode of ['off', 'dry']) {
            expect(gaugeOf(mode)?.secondaryText).toBeUndefined();
            expect(gaugeOf(mode)?.secondaryValue).toBeNull();
            expect(gaugeOf(mode)?.more).toBeUndefined();
        }

        expect(thermostatTileContent(pump(), { temperature: null, setpoint: null, cooling: null }, 'en').gauge?.secondaryText).toBe('-');
        // One set point applies in every mode but off.
        expect(setpointsFor(false, 'cool')).toEqual(['setpoint']);
        expect(setpointsFor(false, 'other')).toEqual(['setpoint']);
        expect(setpointsFor(false, 'off')).toEqual([]);
        expect(setpointsFor(false, undefined)).toEqual(['setpoint']);
    });

    it('keeps set points within the tile\'s limits and the device\'s, the narrower of the two (TV-13)', () => {
        const device = { kind: 'number', min: 5, max: 30, step: 0.1 } as const;

        expect(setpointRange(device, { min: 18, max: 22 })).toEqual({ min: 18, max: 22, step: 0.1 });
        expect(setpointRange(device, { min: 0, max: 40, step: 0.5 })).toEqual({ min: 5, max: 30, step: 0.5 });
        expect(setpointRange(undefined, { min: 18 })).toEqual({ min: 18, max: 30, step: 0.5 });
        // Beyond the usual range, as for hot water.
        expect(setpointRange(undefined, { min: 35 })).toEqual({ min: 35, max: 50, step: 0.5 });
        expect(setpointRange(undefined, { unit: '°F' })).toEqual({ min: 59, max: 86, step: 1 });
        // Limits that leave nothing count for nothing.
        expect(setpointRange(device, { min: 40, max: 50 })).toEqual({ min: 5, max: 30, step: 0.1 });
    });

    it('keeps heating a step below cooling (TV-11), and sends them so that they never cross (TV-12)', () => {
        const range = { min: 16, max: 28, step: 0.5 };
        const apart = apartRanges({ setpoint: range, cooling: range }, { setpoint: 20, cooling: 21 });

        expect(apart).toEqual({ setpoint: { min: 16, max: 20.5, step: 0.5 }, cooling: { min: 20.5, max: 28, step: 0.5 } });
        expect(stepSetpoint(20, 5, apart.setpoint)).toBe(20.5);
        expect(apartRanges({ setpoint: range, cooling: range }, { setpoint: 16, cooling: 16 }).setpoint.max).toBe(16);

        expect(sendingOrder(24, 26)).toEqual(['cooling', 'setpoint']);
        expect(sendingOrder(24, 22)).toEqual(['setpoint', 'cooling']);
        expect(sendingOrder(24, undefined)).toEqual(['setpoint', 'cooling']);
    });

    it('takes limits and allowed modes for a device that is a thermostat too (QTV-2)', () => {
        const tile = TileSchema.parse({ type: 'thermostat', layout: { x: 1, y: 1, width: 4, height: 4 }, options: { min: 18, max: 22, step: 1, modes: [{ value: 'eco' }] } }) as ThermostatTile;

        expect(byValuesOf(tile.options)).toBeUndefined();
        expect(tile.options).toMatchObject({ source: 'primary', min: 18, max: 22, step: 1, modes: [{ value: 'eco' }] });
    });
});

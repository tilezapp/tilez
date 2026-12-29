import { z } from 'zod';
import { BOUND, ColorsSchema, NameSchema, SECTION, SourceRefSchema, about, essential, numberFormat, sourceOf, suggest } from '../schema_fields.ts';
import { IN_GAUGE_COLORS, gaugeColorFields, gaugeLookField } from './gauge_look.ts';
import { LOOK_DEFAULTS } from '../style_defaults.ts';

// The thermostat tile: the room's temperature on a dial, and the set point a tap changes. Set up one
// of two ways (device-roles.md TH-1): a thermostat, one device read whole as the thermostat role; or
// separate values, for sources that know no thermostat, the legacy tile's way, which older files are
// (thermostat-tile.md: two set points, a mode, a state, limits and the modes allowed).

/** What a mode is, whatever its source calls it (TV-4): it decides the set point that applies and the icon. */
const MODE_KINDS = ['auto', 'heat', 'cool', 'off', 'other'] as const;
/** What a thermostat can be doing (TV-6). */
const STATE_KINDS = ['heating', 'cooling', 'idle', 'fan', 'off'] as const;

/** A value as a file writes it: a text, a number, or on and off. */
const PlainValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/** One mode the card offers (TV-4): `is` and `value` each follow from the other where one is left out. */
export const ThermostatModeSchema = z.object({
    is: z.enum(MODE_KINDS).optional().meta({
        ...about('Mode', 'What this mode does. Empty: what its value says, such as heat.'),
        'x-labels': { auto: 'Auto', heat: 'Heat', cool: 'Cool', off: 'Off', other: 'Other' },
    }),
    value: PlainValueSchema.optional().meta({ ...about('Value', 'What the device calls it, if not auto, heat, cool or off.'), ...BOUND }),
    name: z.string().optional().meta(about('Name', 'Shown on the card. Empty: the usual name.')),
})
.meta({ title: 'Mode' });

/** A value of the state's source that means a state (TV-6), where it is not the usual word. */
export const ThermostatStateValueSchema = z.object({
    value: PlainValueSchema.meta(about('Value', 'The value that means this state, such as 3.')),
    is: z.enum(STATE_KINDS).meta({ ...about('State'), 'x-labels': { heating: 'Heating', cooling: 'Cooling', idle: 'Idle', fan: 'Fan', off: 'Off' } }),
})
.meta({ title: 'State' });

const modesField = z.array(ThermostatModeSchema).default([]).meta(about('Allowed modes', 'The modes the card offers, in this order. None: every mode the device names.', 'thermostat-modes'));
const stepField = z.number().positive().optional().meta({ ...about('Step', 'What − and + change a set point by. Empty: the device\'s own, or 0.5.'), ...BOUND });

/** A set point's limits (TV-13), within the device's own. */
const limitFields = {
    min: z.number().optional().meta({ ...about('Lowest', 'The lowest it can be set to. Empty: the device\'s own, or 15.'), ...BOUND }),
    max: z.number().optional().meta({ ...about('Highest', 'The highest it can be set to. Empty: the device\'s own, or 30.'), ...BOUND }),
};

/** Where a value is set, for a system that is read in one place and set in another (TV-14). */
const throughField = sourceOf(NameSchema.optional(), { gives: [], commands: true, sets: true, label: 'Set through', whenUnset: 'The same data source' }, 'For a value that is read in one place and set in another.');

const GaugeSchema = z.object({
    min: z.number().default(10).meta(about('From')),
    max: z.number().default(30).meta(about('To')),
    colors: ColorsSchema.default(LOOK_DEFAULTS.thermostat.gauge.colors).meta({ ...about('Gradient', 'Pick one, or make your own from two or more colors.', 'colors'), ...IN_GAUGE_COLORS }),
    ...gaugeColorFields,
    look: gaugeLookField,
})
.prefault({})
.meta(about('Gauge', 'the dial'));

/**
 * The first way: a device that is a thermostat (device-roles.md DR-5), nothing else to pick. Strict,
 * so that an older file's options, which name a temperature and a set point, are the other way.
 */
export const ThermostatByDeviceSchema = z.strictObject({
    source: essential(sourceOf(SourceRefSchema, { gives: ['thermostat'], sends: true, label: 'Thermostat' })),
    numberFormat: numberFormat('0.0'),
    ...limitFields,
    step: stepField,
    modes: modesField,
    gauge: GaugeSchema,
})
.meta(about('A thermostat', 'One device that is a thermostat: its temperature, set point and mode together.'));

/**
 * The other way: each value from a source of its own (TV-1). `setpoint` is the only set point, or
 * the heating one where there is a `cooling` (TV-16), whose number is written as the first's.
 */
export const ThermostatByValuesSchema = z.object({
    temperature: essential(z.object({
        source: sourceOf(NameSchema, { gives: ['number'], label: 'Temperature' }),
        numberFormat: numberFormat('0.0'),
    })
    .meta(about('Temperature', 'the room\'s temperature'))),

    setpoint: essential(z.object({
        source: sourceOf(NameSchema, { gives: ['number'], sends: true, label: 'Set point' }),
        numberFormat: numberFormat('0.0'),
        unit: z.string().default('').meta({ ...about('Unit', 'shown after it'), ...suggest('unit') }),
        through: throughField,
        command: z.string().min(1).optional().meta(about('Command', 'The command that changes the set point. Empty: the usual one.', 'command-name')),
        ...limitFields,
    })
    .meta(about('Set point', 'The temperature asked for, which a tap changes. For heating, where there is one for cooling too.'))),

    cooling: z.object({
        source: sourceOf(NameSchema, { gives: ['number'], sends: true, label: 'Data source' }),
        through: throughField,
        command: z.string().min(1).optional().meta(about('Command', 'The command that changes the cooling set point. Empty: the usual one.', 'command-name')),
        ...limitFields,
    })
    .optional()
    .meta({ ...about('Cooling set point', 'For a system that heats and cools, with a set point for each.'), ...SECTION }),

    step: stepField,

    mode: z.object({
        source: sourceOf(NameSchema, { gives: ['text'], sends: true, label: 'Data source' }),
        through: throughField,
        command: z.string().min(1).optional().meta(about('Command', 'The command that changes the mode. None: the mode is only shown.', 'command-name')),
        modes: modesField,
    })
    .optional()
    .meta({ ...about('Mode', 'Such as heat or cool, shown above the temperature. It decides which set point applies.'), ...SECTION }),

    state: z.object({
        source: sourceOf(NameSchema, { gives: ['text', 'onOff'], label: 'Data source' }),
        onMeans: z.enum(['heating', 'cooling']).default('heating').meta({ ...about('On means', 'For a source that is on or off, such as a boiler\'s relay.'), 'x-labels': { heating: 'Heating', cooling: 'Cooling' } }),
        values: z.array(ThermostatStateValueSchema).default([]).meta(about('Values', 'What the source\'s values mean, where they are not heating, cooling, idle, fan or off.')),
    })
    .optional()
    .meta({ ...about('State', 'What it is doing now, such as heating, shown as an icon.'), ...SECTION }),

    gauge: GaugeSchema,
})
.meta(about('Separate values', 'A temperature and a set point, each from its own source, such as a sensor and a relay. A mode and a state can be added.'));

/** One of the two ways (F-3); a new tile, with no options, is a thermostat. */
export const ThermostatOptionsSchema = z.union([ThermostatByDeviceSchema, ThermostatByValuesSchema]).prefault({});

export type ThermostatByValues = z.output<typeof ThermostatByValuesSchema>;
export type ThermostatMode = z.output<typeof ThermostatModeSchema>;
export type ThermostatModeKind = NonNullable<ThermostatMode['is']>;

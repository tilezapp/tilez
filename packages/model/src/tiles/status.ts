import { z } from 'zod';
import { BOUND, ColorSchema, ConditionSchema, SourceRefSchema, about, essential, numberFormat, sourceOf } from '../schema_fields.ts';
import { TileStyleSchema } from '../tile_style.ts';
import { LOOK_DEFAULTS, choiceOf } from '../style_defaults.ts';

const STATUS_SHOWS = ['both', 'icon', 'text'] as const;

// The status tile (docs/specs/status-tile.md, issue #17): its source's value shown as a state, a
// text or an icon; with a command, a tap changes it (a mode).

/** A value as a file writes it: a text, a number, or on and off. */
const PlainValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/**
 * One state (ST-2): which values it is (`value`, else `when`, else every other), and how it shows.
 */
export const StatusStateSchema = z.object({
    value: PlainValueSchema.optional().meta(about('Value', 'The value that means this state, such as on or 2.')),
    when: ConditionSchema.optional().meta(about('When', 'or a condition on a number, such as value > 5', 'condition')),
    text: z.string().optional().meta(about('Text', 'Shown for this state. Empty: the value itself.')),
    icon: z.string().optional().meta(about('Icon', 'by its name in the icon set', 'icon')),
    color: ColorSchema.optional().meta(about('Color', 'of the icon and the text', 'color')),
    send: PlainValueSchema.optional().meta({ ...about('Value to send', 'What choosing this state sends, if not its value.'), ...BOUND }),
    style: TileStyleSchema.optional().meta(about('Tile style', 'the tile\'s style while it is this state', 'tile-style')),
}).meta({ title: 'State' });

export const StatusOptionsSchema = z.object({
    // A light or thermostat read whole is shown by its main state (on or off, its mode): the tile's stateValueOf.
    source: sourceOf(SourceRefSchema, { gives: ['text', 'number', 'onOff', 'level', 'light', 'thermostat'], sends: true, label: 'State' }),
    command: z.string().min(1).optional().meta(about('Command', 'What changes the state when you choose one. None: only show it.', 'mode-command')),
    states: essential(z.array(StatusStateSchema).default([]).meta(about('States', 'top to bottom: the first that matches the value is shown'))),
    show: z.enum(STATUS_SHOWS).default(choiceOf(STATUS_SHOWS, LOOK_DEFAULTS.status.show)).meta({ ...about('Show'), 'x-labels': { both: 'Icon and text', icon: 'Icon only', text: 'Text only' } }),
    numberFormat: numberFormat('0.##'),
});

export type StatusState = z.infer<typeof StatusStateSchema>;

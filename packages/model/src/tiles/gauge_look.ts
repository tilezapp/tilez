import { z } from 'zod';
import { ColorSchema, about } from '../schema_fields.ts';
import { ColorOrNoneSchema } from '../tile_style.ts';

// What every gauge has beside its scale and colors (docs/specs/gauge-styles.md §3), for the value
// tile's gauge and the thermostat's dial. Which style draws it is the tile style's `gaugeStyle`.

/** A color from a value on (Home Assistant's segments, Grafana's thresholds). */
export const ThresholdSchema = z.object({
    from: z.number().meta(about('From', 'the value this color starts at')),
    color: ColorSchema.meta(about('Color', undefined, 'color')),
}).meta({ title: 'Threshold' });

export type Threshold = z.infer<typeof ThresholdSchema>;

/**
 * The look of a gauge, shared by its styles: each uses those it has (the spec's §2 says which). Left
 * out, a style's own default.
 */
export const GaugeLookSchema = z.object({
    thickness: z.number().min(1).max(50).optional().meta(about('Thickness', 'of the arc, ring or bar, in percent of the gauge')),
    steps: z.number().int().min(2).max(100).optional().meta(about('Steps', 'How many ticks, blocks, cells or dots.')),
    sweep: z.number().min(90).max(360).optional().meta(about('Angle', 'How far around the dial goes, in degrees (360 is a full circle).')),
    roundEnds: z.boolean().optional().meta(about('Round ends')),
    vertical: z.boolean().optional().meta(about('Upright', 'a bar, cells or bullet standing up')),
    numbers: z.boolean().optional().meta(about('Numbers', 'on the scale, where the style has them')),
    accent: ColorSchema.optional().meta(about('Accent', 'the needle, the knob, the glow, the fill', 'color')),
    markSecond: z.boolean().optional().meta(about('Second value on the scale', 'Also marks the second value, such as a set point, on the scale.')),
});

export type GaugeLook = z.infer<typeof GaugeLookSchema>;

/**
 * Marks a gauge's color fields (the gradient, the thresholds, one color, the track): the editor
 * shows them together, in one "Colors" row with the coloring (issue #24), not one row each.
 */
export const IN_GAUGE_COLORS = { 'x-in': 'gauge-colors' } as const;

/** The gauge's coloring and the colors beside its gradient (`colors`, the tile's own), for a tile's gauge object. */
export const gaugeColorFields = {
    thresholds: z.array(ThresholdSchema).default([]).meta({ ...about('Thresholds', 'Colors that start at a value, such as yellow from 24 and red from 27.'), ...IN_GAUGE_COLORS }),
    // The editor's "Colors" row, with the fields above and below (and the gauge's style, issue #24).
    coloring: z.enum(['gradient', 'threshold', 'single']).optional().meta({
        ...about('Coloring', 'the gradient, the color of the threshold the value is in, or one color; by the thresholds where there are any, else one color where one is set', 'gauge-colors'),
        'x-labels': { gradient: 'Gradient', threshold: 'By thresholds', single: 'One color' },
    }),
    /** The gauge in one color (issue #23). */
    color: ColorSchema.optional().meta({ ...about('Color', 'the gauge\'s one color', 'color'), ...IN_GAUGE_COLORS }),
    // Left out, each gauge style draws its own (a faint white on most); "none" draws none.
    track: ColorOrNoneSchema.optional().meta({ ...about('Unfilled part', 'the part of the scale not filled', 'color'), 'x-none': 'This gauge style\'s own', ...IN_GAUGE_COLORS }),
};

export const gaugeLookField = GaugeLookSchema.optional().meta(about('Look', 'thickness, steps, sweep and the like, where the style has them'));

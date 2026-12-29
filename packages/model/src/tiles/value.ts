import { z } from 'zod';
import { ColorSchema, ColorsSchema, ConditionSchema, NameSchema, SourceRefSchema, about, essential, numberFormat, part, sourceOf, suggest, transform } from '../schema_fields.ts';
import { TileStyleSchema } from '../tile_style.ts';
import { IN_GAUGE_COLORS, gaugeColorFields, gaugeLookField } from './gauge_look.ts';
import { LOOK_DEFAULTS, choiceOf } from '../style_defaults.ts';

// The value tile: a number with its unit, optionally on a gauge and with a sparkline below or behind it.

export const UNIT_POSITIONS = ['right-top', 'right-center', 'right-bottom', 'below'] as const;
export type UnitPosition = (typeof UNIT_POSITIONS)[number];

export const SPARKLINE_PLACEMENTS = ['below', 'behind'] as const;

/** The name of a value tile's source that the app adds for a sparkline from the hub: no source a tile has can be called so (DL-21). */
export const HUB_SPARKLINE_SOURCE = '.hub-history';

/** The name of the source the app adds for a sparkline whose connection keeps a history of the value itself (tiles.md SP-14). */
export const OWN_SPARKLINE_SOURCE = '.history';

/** The connection the app adds for a sparkline from the hub: no dashboard's connection can be called so. */
export const HUB_HISTORY_CONNECTION = '.hub';

/** The period of a sparkline whose history the app asks for, when it gives none. */
export const HUB_SPARKLINE_PERIOD = '24h';

/** The periods and groupings a history from the hub offers, by their names (the values are what the hub takes). */
export const HUB_PERIOD_LABELS = { '1h': '1 hour', '6h': '6 hours', '12h': '12 hours', '24h': '24 hours', '7d': '7 days', '30d': '30 days' };
export const HUB_GROUPING_LABELS = { '1m': '1 minute', '5m': '5 minutes', '15m': '15 minutes', '30m': '30 minutes', '1h': '1 hour', '1d': '1 day' };

/** About how many points such a sparkline has when it gives no grouping: one fitting the period is chosen. */
export const HUB_SPARKLINE_POINTS = 500;

/** What a sparkline from the hub takes of each interval, as the hub's history gives it (DL-22). */
export const HUB_SPARKLINE_FUNCTIONS = ['mean', 'min', 'max', 'last', 'sum'] as const;
export type SparklinePlacement = (typeof SPARKLINE_PLACEMENTS)[number];

/**
 * A value tile's sparkline (tiles spec §3, issue #13): one source's readings as a line below the
 * value, scaled to them. Its source left out: the value's own (SP-4).
 */
export const SparklineSchema = z.object({
    source: sourceOf(NameSchema.optional(), { gives: ['history', 'number'], label: 'Data source', whenUnset: 'Same as the value' }, 'the value’s own when left out'),
    /**
     * The value's history as the Tilez Hub logs it (data-logging.md DL-21): the app asks the hub
     * this device is paired with, by the signature of the value's own source, instead of `source`.
     */
    fromHub: z.boolean().optional().meta(about('From the hub', 'Use the history the Tilez Hub keeps of this value. Stays empty if the hub doesn’t log it.')),
    period: z.string().optional().meta({ ...about('Period', 'How far back. Empty: the data source\'s own period, or 24 hours.'), 'x-none': 'Standard', ...suggest(['1h', '6h', '12h', '24h', '7d', '30d']), 'x-labels': HUB_PERIOD_LABELS, 'x-showWhen': { fromHub: [true] } }),
    /** Left out: the shortest round interval that gives no more than HUB_SPARKLINE_POINTS over the period. */
    grouping: z.string().optional().meta({
        ...about('One point every', 'Empty: chosen to fit the period.'),
        'x-none': 'Standard',
        ...suggest(['1m', '5m', '15m', '30m', '1h', '1d']),
        'x-labels': HUB_GROUPING_LABELS,
        'x-showWhen': { fromHub: [true] },
    }),
    func: z.enum(HUB_SPARKLINE_FUNCTIONS).optional().meta({
        ...about('Each point shows', 'Empty: the data source\'s own calculation, or the average.'),
        'x-none': 'Standard',
        'x-labels': { mean: 'The average', min: 'The lowest', max: 'The highest', last: 'The last', sum: 'The sum' },
        'x-showWhen': { fromHub: [true] },
    }),
    color: ColorSchema.default(LOOK_DEFAULTS.value.sparkline.color).meta(about('Color', undefined, 'color')),
    /** Device pixels, as the graph's line was (SP-7). */
    lineWidth: z.number().positive().default(LOOK_DEFAULTS.value.sparkline.lineWidth).meta(about('Line width', 'in pixels')),
    /** The area below the line in its color, half opaque at the highest reading, clear at the bottom (SP-10). */
    fill: z.boolean().default(LOOK_DEFAULTS.value.sparkline.fill).meta(about('Fill', 'the area below the line, fading out to the bottom')),
    /** In percent of the tile's content area (SP-12, issue #29): 20 below, 100 behind when left out. */
    height: z.number().min(5).max(100).optional().meta(about('Height', 'in percent of the tile: 20 below the value, 100 behind it when left out')),
    /** In a strip below the value, or across the whole tile behind it (SP-11). */
    placement: z.enum(SPARKLINE_PLACEMENTS).default(choiceOf(SPARKLINE_PLACEMENTS, LOOK_DEFAULTS.value.sparkline.placement)).meta({
        ...about('Placement', 'in a strip below the value, or across the whole tile behind it'),
        'x-labels': { below: 'Below the value', behind: 'Behind the value' },
    }),
});

/**
 * A style rule (dashboard-editor spec §5.10): while `when` holds for the value the tile shows, `style`
 * applies over the tile's own, any of its properties. Every rule that holds applies, top to bottom.
 */
export const StyleRuleSchema = z.object({
    when: ConditionSchema.meta(about('When', 'a condition on the value, such as value > 10 or value >= 5 and value < 10', 'condition')),
    style: TileStyleSchema.default({}).meta(about('Style', 'How the tile looks while the condition is true.', 'tile-style')),
    /** The caption while it holds, over the tile's (SR-8). */
    caption: z.string().optional().meta(about('Caption', 'Text below the value while the condition is true, such as Comfortable.')),
}).meta({ title: 'Rule' });

export const ValueOptionsSchema = z.object({
    // A list too: the value is its last reading (SP-5).
    source: sourceOf(SourceRefSchema, { gives: ['number', 'level', 'history'], label: 'Data source' }),
    numberFormat: numberFormat('0'),
    transform: transform(),
    color: ColorSchema.optional().meta(about('Color', 'of the number', 'color')),
    /** Text only, shown after the number, or below it on a gauge (tiles spec TU-1). */
    unit: essential(z.string().default('').meta({ ...about('Unit', 'shown after the number, such as °C'), ...suggest('unit') })),
    /** The unit's size in percent of its usual size (tiles spec TU-5, issue #6). */
    unitSize: z.number().min(25).max(400).default(LOOK_DEFAULTS.value.unitSize).meta(about('Unit size', 'in percent: 100 as usual, 200 double')),
    /** Where the unit goes beside the number (tiles spec TU-6, issue #25); a gauge places it itself. */
    unitPosition: z.enum(UNIT_POSITIONS).default(choiceOf(UNIT_POSITIONS, LOOK_DEFAULTS.value.unitPosition)).meta({
        ...about('Unit position', 'beside the number; a gauge has it below the number'),
        'x-labels': { 'right-top': 'Right, at the top', 'right-center': 'Right, in the middle', 'right-bottom': 'Right, at the bottom', 'below': 'Below the number' },
    }),
    /** A line of text below the value (SR-8), in the text color; a style rule's over it. */
    caption: z.string().optional().meta(about('Caption', 'a line of text below the value; style rules can change it')),
    gauge: z.object({
        min: z.number().default(0).meta(about('Min')),
        max: z.number().meta(about('Max')),
        colors: ColorsSchema.default(LOOK_DEFAULTS.value.gauge.colors).meta({ ...about('Gradient', 'Pick one, or make your own from two or more colors.', 'colors'), ...IN_GAUGE_COLORS }),
        ...gaugeColorFields,
        icon: z.string().optional().meta(about('Icon', 'in the middle', 'icon')),
        iconColor: ColorSchema.optional().meta(about('Icon color', undefined, 'color')),
        secondary: z.object({
            source: sourceOf(NameSchema, { gives: ['number', 'level'], label: 'Data source' }),
            numberFormat: numberFormat('0'),
            unit: z.string().default('').meta({ ...about('Unit', 'shown after it'), ...suggest('unit') }),
            color: ColorSchema.optional().meta(about('Color', undefined, 'color')),
        })
        .optional()
        .meta(about('Second value', 'a smaller value below the first')),
        /**
         * Values beyond the first two, each a ring of its own in the rings style (the owner:
         * a gauge can show several values); on the gauge's
         * scale unless they set their own.
         */
        more: z.array(z.object({
            source: sourceOf(NameSchema, { gives: ['number', 'level'], label: 'Data source' }),
            numberFormat: numberFormat('0'),
            unit: z.string().default('').meta({ ...about('Unit', 'shown after it'), ...suggest('unit') }),
            color: ColorSchema.optional().meta(about('Color', undefined, 'color')),
            min: z.number().optional().meta(about('Min', 'the gauge\'s when left out')),
            max: z.number().optional().meta(about('Max', 'the gauge\'s when left out')),
        }).meta({ title: 'Value' }))
        .default([])
        .meta(about('More values', 'for the rings style: a ring and a number each')),
        look: gaugeLookField,
    })
    .optional()
    // A style may add one, with its range or else 0 to 100 (tile-styles.md TY-2).
    .meta({ ...about('Gauge', 'the value on a dial'), ...part({ min: 0, max: 100 }) }),
    sparkline: SparklineSchema.optional().meta({ ...about('Trend', 'readings over time as a line below or behind the value'), ...part({}) }),
    styleRules: z.array(StyleRuleSchema).default([]).meta(about('Style rules', 'Change how the tile looks when the value meets a condition. When several apply, the lowest one wins.')),
});

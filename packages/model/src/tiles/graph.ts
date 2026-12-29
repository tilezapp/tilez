import { z } from 'zod';
import { ColorSchema, NameSchema, about, essential, jsonObject, numberFormat, sourceOf, suggest } from '../schema_fields.ts';
import { ThresholdSchema } from './gauge_look.ts';
import { HUB_GROUPING_LABELS, HUB_PERIOD_LABELS, HUB_SPARKLINE_FUNCTIONS, HUB_SPARKLINE_SOURCE } from './value.ts';
import { LOOK_DEFAULTS } from '../style_defaults.ts';

// The graph tile: readings over time, as lines or bars, with axes, a legend and the values at a tap
// (docs/specs/graph-tile.md).

export const GRAPH_FILLS = ['none', 'solid', 'fade'] as const;

/** The name of the source the app adds for a series from the hub, by its place (data-logging.md DL-29): no source a tile has can be called so. */
export const hubSeriesSource = (index: number) : string => `${HUB_SPARKLINE_SOURCE}-${index}`;
export type GraphFill = (typeof GRAPH_FILLS)[number];

export const GraphSchema = z.object({
    type: z.enum(['line', 'bar']).default('line').meta({ ...about('Kind', 'lines or bars'), 'x-labels': { line: 'Lines', bar: 'Bars' } }),
    /** Device pixels, as in the legacy view. */
    lineWidth: z.number().positive().default(LOOK_DEFAULTS.graph.graph.lineWidth).meta(about('Line width', 'in pixels')),
    series: essential(z
        .array(
            z.object({
                source: sourceOf(NameSchema, { gives: ['history', 'number'], label: 'Data source' }),
                /**
                 * The source's history as the Tilez Hub logs it (data-logging.md DL-29), as a value
                 * tile's sparkline from the hub (DL-21): its period, grouping and function are the series'.
                 */
                fromHub: z.boolean().optional().meta(about('From the hub', 'Use the history the Tilez Hub keeps of this value. Stays empty if the hub doesn’t log it.')),
                period: z.string().optional().meta({ ...about('Period', 'How far back. Empty: 24 hours.'), ...suggest(['1h', '6h', '12h', '24h', '7d', '30d']), 'x-labels': HUB_PERIOD_LABELS, 'x-showWhen': { fromHub: [true] } }),
                grouping: z.string().optional().meta({
                    ...about('One point every', 'Empty: chosen to fit the period.'),
                    ...suggest(['1m', '5m', '15m', '30m', '1h', '1d']),
                    'x-labels': HUB_GROUPING_LABELS,
                    'x-showWhen': { fromHub: [true] },
                }),
                func: z.enum(HUB_SPARKLINE_FUNCTIONS).optional().meta({
                    ...about('Each point shows', 'Empty: the average.'),
                    'x-labels': { mean: 'The average', min: 'The lowest', max: 'The highest', last: 'The last', sum: 'The sum' },
                    'x-showWhen': { fromHub: [true] },
                }),
                color: ColorSchema.default('#ffffff').meta(about('Color', undefined, 'color')),
                cumulative: z.boolean().default(false).meta(about('Adds up', 'each value added to the ones before')),
                /** In the legend and the values at a tap (GR-6, GR-7). */
                label: z.string().optional().meta(about('Label', 'Its name in the legend, and when you tap the graph.')),
                /** Under a line, in its color (GR-3). */
                fill: z.enum(GRAPH_FILLS).default('none').meta({
                    ...about('Fill', 'the area under a line, in its color'),
                    'x-labels': { none: 'None', solid: 'Plain', fade: 'Fading out to the bottom' },
                }),
                /** A bar's color from its value (the owner, 2026-10-29: cheap prices green, dear ones red). */
                // Shown for lines too: a hidden field loses its value in the editor (`setField`), and switching
                // the kind to lines and back would drop the thresholds (the owner chose to show it, 2026-10-29).
                thresholds: z.array(ThresholdSchema).default([]).meta(about('Bar colors', 'For bars: colors that start at a value, such as orange from 0.30 and red from 0.40.')),
                /** Chart.js' own dataset options, over what the tile sets for the series (GR-14). */
                chartOptions: jsonObject('Chart.js settings (JSON)', 'For experts: Chart.js settings for this series, such as { "stepped": true }.'),
            }).meta({ title: 'Series' }),
        )
        .min(1)
        .meta(about('Series', 'the readings shown, each its own line or bars'))),
    /** After the values on the value axis and at a tap (GR-1, GR-7). */
    unit: z.string().default('').meta({ ...about('Unit', 'shown after the values, such as W'), ...suggest('unit') }),
    /** The bars' values and the values at a tap; the axis rounds its own. */
    numberFormat: numberFormat('0.#'),
    /** The value axis from the readings unless fixed (GR-4). */
    min: z.number().optional().meta(about('Lowest value', 'at the bottom; from the readings when left out')),
    max: z.number().optional().meta(about('Highest value', 'at the top; from the readings when left out')),
    /** On for every graph unless turned off (GR-1, QGR-3). */
    timeAxis: z.boolean().default(LOOK_DEFAULTS.graph.graph.timeAxis).meta(about('Time axis', 'the times along the bottom')),
    valueAxis: z.boolean().default(LOOK_DEFAULTS.graph.graph.valueAxis).meta(about('Value axis', 'the values at the left')),
    grid: z.boolean().default(LOOK_DEFAULTS.graph.graph.grid).meta(about('Grid lines', 'faint lines at the axes’ values')),
    legend: z.boolean().default(LOOK_DEFAULTS.graph.graph.legend).meta(about('Legend', 'the series’ labels, with more than one series')),
    barValues: z.boolean().default(LOOK_DEFAULTS.graph.graph.barValues).meta(about('Bar values', 'each bar’s value above it, where there is room')),
    /** Chart.js' own options, over what the tile sets (GR-13). */
    chartOptions: jsonObject('Chart.js settings (JSON)', 'For experts: Chart.js settings, such as { "scales": { "y": { "position": "right" } } }.'),
});

export const GraphOptionsSchema = z.object({ graph: GraphSchema.meta(about('Graph')) });

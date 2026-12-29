import { z } from 'zod';
import { ColorSchema, SourceRefSchema, about, sourceOf } from '../schema_fields.ts';

// The weather forecast tile (docs/specs/weather.md §4, issue #19): one horizon of a weather
// source's forecast, the next hours, the next days and nights, or the week, as slots in rows. One
// per tile (the owner, on #19: showing all three made the tile too complicated to set up).

export const FORECAST_HORIZONS = ['short', 'medium', 'long'] as const;
export type ForecastHorizon = (typeof FORECAST_HORIZONS)[number];

/** Rain and wind above the defaults are orange, then red, when the tile sets no colors of its own (the owner, #20). */
const ALERT_ORANGE = '#ffa94d';
const ALERT_RED = '#ff7070';

/** A color for rain or wind above an amount (WT-9, issue #20), in the forecast's own unit. */
export const ForecastThresholdSchema = z.object({
    above: z.number().min(0).meta(about('Above', 'in the forecast\'s unit: mm or in for rain, kph or mph for wind')),
    color: ColorSchema.meta(about('Color', undefined, 'color')),
}).meta({ title: 'Threshold' });

export type ForecastThreshold = z.infer<typeof ForecastThresholdSchema>;

/** The colors of a tile that sets none of its own (the owner, #20): above 5 and 10 mm, and above 20 and 40 kph. */
export const FORECAST_RAIN_COLORS: readonly ForecastThreshold[] = [{ above: 5, color: ALERT_ORANGE }, { above: 10, color: ALERT_RED }];
export const FORECAST_WIND_COLORS: readonly ForecastThreshold[] = [{ above: 20, color: ALERT_ORANGE }, { above: 40, color: ALERT_RED }];

export const ForecastOptionsSchema = z.object({
    source: sourceOf(SourceRefSchema, { gives: ['forecast'], label: 'Weather' }),
    horizon: z.enum(FORECAST_HORIZONS).default('medium').meta({
        ...about('Forecast', 'the next hours, the next days and nights, or the week'),
        'x-labels': { short: 'Next hours', medium: 'Next days and nights', long: 'This week' },
    }),
    slots: z.number().int().min(1).max(24).optional().meta(about('How many', 'Hours or days to show. Empty: 6 hours, 6 days and nights, or 7 days.')),
    showRain: z.boolean().default(true).meta(about('Rain', 'in mm, with its chance')),
    showWind: z.boolean().default(true).meta(about('Wind', 'from the calmest to the strongest, with its direction')),
    rainColors: z.array(ForecastThresholdSchema).default([...FORECAST_RAIN_COLORS]).meta(about('Rain colors', 'The rain in a color above an amount. The highest that applies wins. As they come, 5 and 10 mm are 0.2 and 0.4 in with imperial units.')),
    windColors: z.array(ForecastThresholdSchema).default([...FORECAST_WIND_COLORS]).meta(about('Wind colors', 'The wind in a color above a speed. The highest that applies wins. As they come, 20 and 40 kph are 12 and 25 mph with imperial units.')),
});

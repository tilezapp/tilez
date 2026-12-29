import { HUB_SPARKLINE_PERIOD, HUB_SPARKLINE_POINTS } from '@tilez/model';
import { intervalFitting, parseDuration } from '@tilez/util';

// A value's history from the connection it is read through (docs/specs/tiles.md SP-14): where the
// driver keeps one, a source of a value now is asked for its past by a few more options. The trend
// of a value tile asks so by itself; the user has nothing to find in the source for it.

type Options = Readonly<Record<string, unknown>>;

/** How a history is asked for: how far back, one value per which interval, and what of each. */
export interface HistorySettings {
    readonly period?: string | undefined;
    readonly grouping?: string | undefined;
    readonly func?: string | undefined;
}

const textOf = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** The settings filled in: the last 24 hours, and an interval that fits the period. */
export function historyAsked(settings: HistorySettings) : { period: string; grouping: string; func?: string } {
    const period = textOf(settings.period) ?? HUB_SPARKLINE_PERIOD;
    const periodMs = parseDuration(period) ?? parseDuration(HUB_SPARKLINE_PERIOD) ?? 0;
    const func = textOf(settings.func);

    return { period, grouping: textOf(settings.grouping) ?? intervalFitting(periodMs, HUB_SPARKLINE_POINTS), ...(func ? { func } : {}) };
}

/** The demo's history that covers a period (demo-driver.md DM-18): the shortest that does, else its longest. */
function demoHistory(period: string) : string {
    const periodMs = parseDuration(period) ?? 0;

    return ['1h', '24h'].find((each) => periodMs <= (parseDuration(each) ?? 0)) ?? '7d';
}

/**
 * The options that ask for the history of what a source reads now; undefined where its driver keeps
 * none, and where the source gives a list already (a grouping, a query of its own), which is used as it is.
 */
export function historyOptionsOf(driver: string, options: Options, settings: HistorySettings) : Record<string, unknown> | undefined {
    // The source's own period, of one value over it (the highest of the last 7 days), is the history's too.
    const asked = historyAsked({ ...settings, period: textOf(settings.period) ?? textOf(options.period) });

    switch (driver) {
        case 'influx':
            return textOf(options.measurement) && textOf(options.field) && !textOf(options.grouping) ? { ...options, ...asked } : undefined;

        case 'tilez-hub':
            return textOf(options.value) && !textOf(options.period) ? { ...options, ...asked } : undefined;

        case 'demo':
            return textOf(options.value) && !textOf(options.history) ? { ...options, history: demoHistory(asked.period) } : undefined;

        default:
            return undefined;
    }
}

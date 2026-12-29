import type { DataSource } from '@tilez/driver-sdk';
import { renderDateTemplate } from '@tilez/util';

// The InfluxQL of the InfluxDB driver (`influx.ts`): what a source asks for, and what its filters offer.

/** How a filter compares a tag: InfluxQL's comparisons for a tag, as Grafana offers them. */
export const INFLUX_COMPARISONS = ['=', '!=', '=~', '!~'] as const;

export function optionalString(value: unknown) : string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A name in InfluxQL: a measurement, a field or a tag. */
export const quotedName = (name: string) : string => `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** A text in InfluxQL. */
const quotedText = (text: string) : string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/** A pattern in InfluxQL, between slashes; one that has its slashes escaped already keeps them so. */
const quotedPattern = (pattern: string) : string => `/${pattern.replace(/\\?\//g, '\\/')}/`;

export function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A source's filters (`where`) as InfluxQL's conditions. One without its tag or its value is an
 * error, not left out: the tile would show what it was to leave out.
 */
function conditionsOf(where: unknown) : string[] {
    return (Array.isArray(where) ? where : []).map((filter: unknown) => {
        const { tag, op = '=', value } = isRecord(filter) ? filter : {};
        const name = optionalString(tag);
        const comparedWith = optionalString(value);

        if (name === undefined || comparedWith === undefined) {
            throw new Error('a filter needs a tag and a value');
        }
        if (!INFLUX_COMPARISONS.some((each) => each === op)) {
            throw new Error(`a filter's condition is one of ${INFLUX_COMPARISONS.join(', ')}`);
        }

        const isPattern = op === '=~' || op === '!~';

        // `::tag`: a field may have the same name.
        return `${quotedName(name)}::tag ${String(op)} ${isPattern ? quotedPattern(comparedWith) : quotedText(comparedWith)}`;
    });
}

/** Conditions that must all hold, as a query's `where`; nothing without any. */
const whereAll = (conditions: readonly string[]) : string => (conditions.length > 0 ? ` where ${conditions.join(' and ')}` : '');

/** The InfluxQL a source asks for, or undefined if it asks for nothing. */
export function buildQuery(source: DataSource, now: Date) : string | undefined {
    const field = optionalString(source.field);
    const measurement = optionalString(source.measurement);
    if (field && measurement) {
        const period = optionalString(source.period);
        const grouping = optionalString(source.grouping);
        const tz = optionalString(source.tz);
        // Grouped: one value per interval, the mean by default; else the last value.
        const func = optionalString(source.func) ?? (grouping ? 'mean' : 'last');

        const conditions = [...conditionsOf(source.where), ...(period ? [`time > now() - ${period}`] : [])];

        let query = `select ${func}(${quotedName(field)}) from ${quotedName(measurement)}${whereAll(conditions)}`;

        if (grouping) {
            query += ` group by time(${grouping}) fill(previous)`;
        }
        if (tz) {
            query += ` tz(${quotedText(tz)})`;
        }

        return query;
    }

    const query = optionalString(source.query);

    return query?.includes('{{') ? renderDateTemplate(query, { now }) : query;
}

/**
 * Asks for the values of a filter's tag, of what the source's other filters leave: the rooms that a
 * chosen device is in. A filter that is not filled in yet leaves everything.
 */
export function filterValuesQuery(measurement: string, tag: string, others: readonly unknown[]) : string {
    const complete = others.filter((filter) => isRecord(filter) && optionalString(filter.tag) !== undefined && optionalString(filter.value) !== undefined);

    return `SHOW TAG VALUES FROM ${quotedName(measurement)} WITH KEY = ${quotedName(tag)}${whereAll(conditionsOf(complete))}`;
}

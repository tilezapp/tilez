import type { Choice, DataSource, Driver, FormPath, Host, Reading, SourceDescription, SourceOptions, TestResult } from '@tilez/driver-sdk';
import { buildQuery, filterValuesQuery, isRecord, optionalString, quotedName } from './influx_query.ts';

// InfluxDB (InfluxQL over the v1 `/query` API), ported from the legacy `InfluxDataService.cs`.
// Each source is either `measurement` + `field` (+ `where`, `func`, `period`, `grouping`, `tz`) or a raw `query` with
// date templating; each is queried when the scheduler says it is due, and reads as a time series.

const QUERY_TIMEOUT_MS = 5_000;

interface SourceState {
    readonly source: DataSource;
    readings: Reading[] | null;
}

/** An InfluxDB's JSON answer to `/query`, version 1 and 2 alike: a result per statement, a series per group of tags. */
interface InfluxAnswer {
    readonly results?: readonly {
        readonly series?: readonly { readonly columns?: readonly string[]; readonly values?: readonly (readonly unknown[])[] }[];
        /** Why the statement could not be done, in an answer that is otherwise fine. */
        readonly error?: string;
    }[];
}

/**
 * The readings in an answer whose times are in milliseconds: of each row its time and its first
 * value, a number, a text or true and false, as its field holds it. A row without a value, such as
 * an interval with nothing in it, is skipped.
 */
export function readingsOf(answer: unknown) : Reading[] {
    const readings: Reading[] = [];

    for (const result of (answer as InfluxAnswer | null)?.results ?? []) {
        if (result.error) {
            throw new Error(result.error);
        }

        for (const series of result.series ?? []) {
            // Only what is measured has a time: what a `SHOW` statement lists is no reading.
            if (series.columns?.[0] !== 'time') {
                continue;
            }

            for (const [time, value] of series.values ?? []) {
                if (typeof time === 'number' && value !== null && value !== undefined) {
                    readings.push({ time, value });
                }
            }
        }
    }

    return readings;
}

/** The values of a column of the first series of an InfluxDB JSON answer (`SHOW …`). */
export function seriesColumn(answer: unknown, column: string) : string[] {
    const first = (answer as InfluxAnswer | null)?.results?.[0];
    if (first?.error) {
        throw new Error(first.error);
    }

    const series = first?.series?.[0];
    const index = series?.columns?.lastIndexOf(column) ?? -1;
    if (!series || index < 0) {
        return [];
    }

    return (series.values ?? []).map((row) => String(row[index]));
}

export class InfluxDriver implements Driver {
    #host!: Host;
    #baseUrl = '';
    #token = '';
    #sources = new Map<string, SourceState>();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const url = optionalString(config.url);
        if (!url) {
            throw new Error('influx: "url" is required');
        }

        this.#host = host;
        const org = encodeURIComponent(optionalString(config.org) ?? '');
        const database = encodeURIComponent(optionalString(config.database) ?? '');
        this.#baseUrl = `${url.replace(/\/+$/, '')}/query?org=${org}&db=${database}`;
        this.#token = optionalString(config.token) ?? '';
    }

    register(source: DataSource) : void {
        this.#sources.set(source.id, { source, readings: null });
    }

    /** One query at a time, as the legacy service did, so that a slow server is not flooded. */
    async refresh(due: readonly DataSource[]) : Promise<void> {
        for (const source of due) {
            const state = this.#sources.get(source.id);
            if (!state) {
                continue;
            }

            try {
                await this.#refreshSource(state, new Date());
            } catch (error) {
                this.#host.fail(state.source, error instanceof Error ? error.message : String(error));
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const readings = this.#sources.get(source.id)?.readings;

        return readings && readings.length > 0 ? readings : null;
    }

    async dispose() : Promise<void> {
        this.#sources.clear();
    }

    async choices(parameter: string, chosen: SourceOptions, path?: FormPath) : Promise<Choice[]> {
        if (path?.[0] === 'where') {
            return this.#filterChoices(parameter, chosen, Number(path[1]));
        }
        if (parameter === 'measurement') {
            const names = seriesColumn(await this.#show('SHOW MEASUREMENTS'), 'name');

            return names.map((name) => ({ value: name, label: name }));
        }
        if (parameter === 'field') {
            const measurement = optionalString(chosen.measurement);
            if (!measurement) {
                throw new Error('choose a measurement first');
            }

            const answer = await this.#show(`SHOW FIELD KEYS FROM ${quotedName(measurement)}`);
            const keys = seriesColumn(answer, 'fieldKey');
            const types = seriesColumn(answer, 'fieldType');

            return keys.map((key, index) => ({ value: key, label: key, ...(types[index] ? { detail: types[index] } : {}) }));
        }

        return [];
    }

    /** A history with a period, a grouping or a query; without, one value, of its field's type (a string field gives a text). */
    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        if ([options.period, options.grouping, options.query].some((option) => optionalString(option) !== undefined)) {
            return { gives: { kind: 'history' }, commands: [] };
        }

        const measurement = optionalString(options.measurement);
        const field = optionalString(options.field);
        if (!measurement || !field) {
            return { commands: [] };
        }

        const answer = await this.#show(`SHOW FIELD KEYS FROM ${quotedName(measurement)}`);
        const type = seriesColumn(answer, 'fieldType')[seriesColumn(answer, 'fieldKey').indexOf(field)];
        const kind = type === 'string' ? 'text' : type === 'boolean' ? 'onOff' : 'number';

        return { gives: { kind }, commands: [] };
    }

    async test() : Promise<TestResult> {
        try {
            const count = seriesColumn(await this.#show('SHOW MEASUREMENTS'), 'name').length;

            return { ok: true, detail: `The database has ${count === 1 ? 'one measurement' : `${count} measurements`}.` };
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }
    }

    /** A filter's tags and their values; of the values, those that go with the other filters. */
    async #filterChoices(parameter: string, chosen: SourceOptions, index: number) : Promise<Choice[]> {
        const measurement = optionalString(chosen.measurement);

        if (!measurement) {
            throw new Error('choose a measurement first');
        }
        if (parameter === 'tag') {
            const names = seriesColumn(await this.#show(`SHOW TAG KEYS FROM ${quotedName(measurement)}`), 'tagKey');

            return names.map((name) => ({ value: name, label: name }));
        }

        const filters: unknown[] = Array.isArray(chosen.where) ? chosen.where : [];
        const current = filters[index];
        const tag = optionalString(isRecord(current) ? current.tag : undefined);

        if (parameter !== 'value' || !tag) {
            return [];
        }

        const values = seriesColumn(await this.#show(filterValuesQuery(measurement, tag, filters.filter((_, at) => at !== index))), 'value');

        return values.map((value) => ({ value, label: value }));
    }

    /** A `SHOW` statement's answer. */
    async #show(statement: string) : Promise<unknown> {
        const response = await this.#host.fetch(`${this.#baseUrl}&q=${encodeURIComponent(statement)}`, {
            headers: { Authorization: `Token ${this.#token}`, Accept: 'application/json' },
            timeoutMs: QUERY_TIMEOUT_MS,
        });
        if (!response.ok) {
            throw new Error(`${statement.split(' ').slice(0, 2).join(' ')} answered ${response.status}`);
        }

        return response.json();
    }

    async #refreshSource(state: SourceState, now: Date) : Promise<void> {
        const query = buildQuery(state.source, now);
        if (!query) {
            throw new Error('the source has neither a query nor a measurement with a field');
        }

        // JSON, not CSV: it keeps a text apart from a number, and says why a query gives nothing.
        const response = await this.#host.fetch(`${this.#baseUrl}&epoch=ms&q=${encodeURIComponent(query)}`, {
            headers: { Authorization: `Token ${this.#token}`, Accept: 'application/json' },
            timeoutMs: QUERY_TIMEOUT_MS,
        });
        if (!response.ok) {
            throw new Error(`query answered ${response.status}`);
        }

        state.readings = readingsOf(await response.json());
        this.#host.notify(state.source);
    }
}

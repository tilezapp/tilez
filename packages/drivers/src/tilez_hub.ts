import type { Choice, DataSource, Driver, Host, Reading, SourceDescription, SourceOptions, TestResult } from '@tilez/driver-sdk';
import { TILEZ_HUB_HISTORY_HOST } from './manifests.ts';

// The history of the Tilez Hub this device is paired with (docs/specs/data-logging.md DL-22): a
// source picks a value the hub logs, by its signature, and reads it as InfluxDB's "Measurement and
// field" does: its latest value, or with a period every value kept (or one per interval of a
// grouping, or one over the period with a function). The driver reaches the hub by a placeholder
// host, the only one its manifest allows; the app's bridge sends what goes there to its hub, the way
// it reaches the hub itself (the page's own server, or the app's pairing with its token).

const BASE = `https://${TILEZ_HUB_HISTORY_HOST}/api/hub/history`;
const REQUEST_TIMEOUT_MS = 15_000;

type Json = Record<string, unknown>;

const isRecord = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));
const optionalString = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** A logged value, as the hub lists them (`GET /api/hub/history/values`). */
interface HubValue {
    signature: string;
    name: string;
    unit?: string;
    connection: string;
    last?: { value: number; at: number };
}

/** The request for a source's readings, or undefined when it names no value. */
export function historyUrl(source: SourceOptions) : string | undefined {
    const value = optionalString(source.value);

    if (value === undefined) {
        return undefined;
    }

    const params = [`value=${encodeURIComponent(value)}`];

    for (const key of ['period', 'grouping', 'func']) {
        const option = optionalString(source[key]);

        if (option !== undefined) {
            params.push(`${key}=${encodeURIComponent(option)}`);
        }
    }

    return `${BASE}?${params.join('&')}`;
}

/** Whether a source reads a history (a list) rather than one value. */
const isHistory = (source: SourceOptions) : boolean => optionalString(source.period) !== undefined;

export class TilezHubDriver implements Driver {
    #host!: Host;
    #readings = new Map<string, Reading[]>();
    #units = new Map<string, string>();

    async init(_config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
    }

    register(_source: DataSource) : void {
        // Each source is read on its own.
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        await Promise.all(due.map(async (source) => {
            try {
                await this.#load(source);
                this.#host.notify(source);
            } catch (error) {
                this.#host.fail(source, messageOf(error));
            }
        }));
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        return this.#readings.get(source.id) ?? null;
    }

    async choices(parameter: string) : Promise<Choice[]> {
        if (parameter !== 'value') {
            return [];
        }

        return (await this.#values()).map((value) => ({
            value: value.signature,
            label: value.name,
            detail: [value.last ? `${value.last.value}${value.unit ? ` ${value.unit}` : ''}` : undefined, `on ${value.connection}`].filter(Boolean).join(' · '),
            gives: { kind: 'number', ...(value.unit ? { unit: value.unit } : {}) },
        }));
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const unit = this.#units.get(optionalString(options.value) ?? '');

        return { gives: isHistory(options) ? { kind: 'history', ...(unit ? { unit } : {}) } : { kind: 'number', ...(unit ? { unit } : {}) }, commands: [] };
    }

    async test() : Promise<TestResult> {
        try {
            const values = await this.#values();

            return { ok: true, detail: values.length === 0 ? 'The Tilez Hub answers, but logs no values yet: they are set up on its admin page, under Data logging.' : `The Tilez Hub logs ${values.length} value${values.length === 1 ? '' : 's'}.` };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#readings.clear();
    }

    async #get(url: string) : Promise<unknown> {
        const response = await this.#host.fetch(url, { timeoutMs: REQUEST_TIMEOUT_MS });

        if (!response.ok) {
            let said = '';

            try {
                const body = (await response.json()) as { error?: unknown };
                said = typeof body.error === 'string' ? body.error : '';
            } catch {
                // Not JSON: the status alone.
            }

            throw new Error(said || `the Tilez Hub answered ${response.status}`);
        }

        return response.json();
    }

    async #values() : Promise<HubValue[]> {
        const answer = await this.#get(`${BASE}/values`);

        if (!isRecord(answer) || !Array.isArray(answer.values)) {
            throw new Error('the Tilez Hub sent no list of logged values');
        }

        const values = answer.values.filter((value): value is HubValue => isRecord(value) && typeof value.signature === 'string' && typeof value.name === 'string' && typeof value.connection === 'string');

        for (const value of values) {
            if (value.unit) {
                this.#units.set(value.signature, value.unit);
            }
        }

        return values;
    }

    async #load(source: DataSource) : Promise<void> {
        const url = historyUrl(source);

        if (url === undefined) {
            throw new Error('choose a value');
        }

        const answer = await this.#get(url);

        if (!isRecord(answer) || !Array.isArray(answer.readings)) {
            throw new Error('the Tilez Hub sent no readings');
        }

        if (typeof answer.unit === 'string') {
            this.#units.set(String(source.value), answer.unit);
        }

        const readings = answer.readings.flatMap((reading): Reading[] =>
            isRecord(reading) && typeof reading.value === 'number' && typeof reading.time === 'number' ? [{ value: reading.value, time: reading.time }] : []);

        this.#readings.set(source.id, readings);
    }
}

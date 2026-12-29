import {
    describeValue,
    type Choice,
    type DataSource,
    type Driver,
    type Host,
    type HostResponse,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type WeatherForecast,
} from '@tilez/driver-sdk';
import { SERVICE_TIMEOUT_MS, serviceRefusal, TILEZ_CLOUD_URL } from './casa_services.ts';
import { NO_PLACE, numberOf, placeOf, type Place } from './place.ts';
import { CURRENT_VALUES, unitsOf, type UnitSystem } from './weather.ts';

// "Tilez weather" (docs/specs/public-services.md SV-15, SV-16, SV-20, SV-23): the weather from Tilez
// Cloud's weather service. Two kinds of source (`read`): `current`, one of
// the current conditions or all of them (weather.md WD-4); `forecast`, the whole forecast as one
// `WeatherForecast`, for the forecast tile. Each source names its place; one
// from before 2026-12-25 has none, and shows its connection's. The driver asks for the current
// conditions and the forecast of a place together, once for the sources that show it, at most every
// `currentEvery` or `forecastEvery` minutes, whichever is shorter.
//
// When the server's answer is stale (a daily limit reached, or the service behind it failing), a
// source that showed the weather before is marked failing with the reason, and keeps what it showed
// (SV-16).

const MINUTE = 60_000;
/** An answer is used again for this much less than the interval, so that a source's next turn, one interval after the last, gets a new one. */
const SLACK_MS = MINUTE;
/** Values there were until 2026-12-26, which a source from before may still ask for. */
const WARNING_VALUES: readonly unknown[] = ['warnings', 'warning', 'warningTexts'];

interface Answer {
    current: Record<string, unknown>;
    forecast: WeatherForecast;
    stale?: string;
}

const readOf = (source: SourceOptions) : 'current' | 'forecast' | undefined => (source.read === 'current' || source.read === 'forecast' ? source.read : undefined);
/** The language of a code such as nl-BE: nl. */
const languageOf = (code: string) : string => /^[a-z]{2}(?![a-z])/.exec(code.toLowerCase())?.[0] ?? 'en';
const nameOf = ({ lat, lon }: Place) : string => `${lat},${lon}`;

class WeatherError extends Error {}

export class CasaWeatherDriver implements Driver {
    #host!: Host;
    /** The place of a connection from before each source had its own. */
    #place: Place | undefined;
    #system: UnitSystem = 'metric';
    #lang = 'en';
    #freshMs = 14 * MINUTE;
    /** The last answer for each place, and when it was asked for. */
    readonly #answers = new Map<string, { at: number; value: Answer }>();
    /** The requests under way, shared by those who ask for the same place meanwhile. */
    readonly #loading = new Map<string, Promise<Answer>>();
    /** Sources that were given a place's weather once: a stale answer marks them failing, the others still get it. */
    readonly #shown = new Set<string>();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
        this.#place = placeOf(config);
        this.#system = config.units === 'imperial' ? 'imperial' : 'metric';
        const deviceLanguage = (globalThis as { navigator?: { language?: string } }).navigator?.language;
        this.#lang = languageOf(typeof config.lang === 'string' && config.lang !== '' ? config.lang : (deviceLanguage ?? 'en'));
        this.#freshMs = Math.max(0, Math.min(numberOf(config.currentEvery) ?? 15, numberOf(config.forecastEvery) ?? 30) * MINUTE - SLACK_MS);
    }

    register(_source: DataSource) : void {
        // Everything a source needs is in its options.
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const byPlace = new Map<string, { place: Place; sources: DataSource[] }>();

        for (const source of due) {
            const place = this.#placeOf(source);

            if (!place) {
                this.#host.fail(source, `this weather ${NO_PLACE}`);
                continue;
            }

            const group = byPlace.get(nameOf(place)) ?? { place, sources: [] };

            group.sources.push(source);
            byPlace.set(nameOf(place), group);
        }

        await Promise.all([...byPlace.values()].map(({ place, sources }) => this.#refreshPlace(place, sources)));
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const place = this.#placeOf(source);
        const answer = place ? this.#answers.get(nameOf(place))?.value : undefined;
        if (!answer) {
            return null;
        }
        if (readOf(source) === 'forecast') {
            return [{ value: answer.forecast }];
        }
        if (readOf(source) !== 'current') {
            return null;
        }
        if (typeof source.value !== 'string') {
            return [{ value: answer.current }];
        }

        return source.value in answer.current ? [{ value: answer.current[source.value] }] : null;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'read') {
            return [
                { value: 'current', label: 'Current conditions', detail: 'one value: the temperature, the wind, …', offers: ['number', 'text', 'record'] },
                { value: 'forecast', label: 'Forecast', detail: 'hours, days and nights, the week: for the forecast tile', gives: { kind: 'forecast' } },
            ];
        }
        if (parameter === 'value' && readOf(chosen) === 'current') {
            // With each value's reading, once the place is known.
            const place = this.#placeOf(chosen);
            const current = place ? (await this.#load(place)).current : undefined;
            const units = unitsOf(this.#system);

            return Object.entries(CURRENT_VALUES).map(([value, spec]) => {
                const gives = spec.gives(units);

                return { value, label: spec.label, ...(current ? { detail: describeValue(current[value] ?? null, gives.unit) } : {}), gives };
            });
        }

        return [];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        if (readOf(options) === 'forecast') {
            return { gives: { kind: 'forecast' }, commands: [] };
        }
        const spec = typeof options.value === 'string' ? CURRENT_VALUES[options.value] : undefined;

        return { gives: spec ? spec.gives(unitsOf(this.#system)) : { kind: 'record' }, commands: [] };
    }

    /** Whether Tilez Cloud answers and has the weather; the place is each tile's. */
    async test() : Promise<TestResult> {
        try {
            const response = await this.#ask('/api/services');
            const { services } = (await response.json()) as { services?: unknown };

            return Array.isArray(services) && services.includes('weather')
                ? { ok: true, detail: 'Tilez Cloud\'s weather answers. Each tile has its own place.' }
                : { ok: false, reason: 'Tilez Cloud has no weather now.' };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#shown.clear();
        this.#answers.clear();
    }

    /** A source's own place, else its connection's from before. */
    #placeOf(source: SourceOptions) : Place | undefined {
        return placeOf(source) ?? this.#place;
    }

    /** One place's weather, for the sources that show it; a place that fails leaves the others alone. */
    async #refreshPlace(place: Place, sources: readonly DataSource[]) : Promise<void> {
        let answer: Answer;

        try {
            answer = await this.#load(place);
        } catch (error) {
            for (const source of sources) {
                this.#host.fail(source, messageOf(error));
            }

            return;
        }

        for (const source of sources) {
            const read = readOf(source);
            const shown = `${source.id} ${nameOf(place)}`;

            if (read === undefined) {
                this.#host.fail(source, 'choose the current conditions or the forecast');
            } else if (read === 'current' && WARNING_VALUES.includes(source.value)) {
                this.#host.fail(source, 'Tilez no longer has weather warnings: choose another value, or remove this tile');
            } else if (read === 'current' && typeof source.value === 'string' && !(source.value in answer.current)) {
                this.#host.fail(source, `the current conditions have no ${source.value}`);
            } else if (answer.stale !== undefined && this.#shown.has(shown)) {
                this.#host.fail(source, `Tilez Cloud's weather is not up to date: ${answer.stale}`);
            } else {
                this.#shown.add(shown);
                this.#host.notify(source);
            }
        }
    }

    /** The server's answer for a place, asked again when it is due. */
    async #load(place: Place) : Promise<Answer> {
        const name = nameOf(place);
        const known = this.#answers.get(name);

        if (known && Date.now() - known.at < this.#freshMs) {
            return known.value;
        }

        const loading = this.#loading.get(name) ?? this.#askWeather(place).finally(() => this.#loading.delete(name));

        this.#loading.set(name, loading);

        return loading;
    }

    async #askWeather(place: Place) : Promise<Answer> {
        const at = Date.now();
        const response = await this.#ask(`/api/services/weather?lat=${place.lat}&lon=${place.lon}&units=${this.#system}&lang=${encodeURIComponent(this.#lang)}`);
        const value = (await response.json()) as Answer;

        if (typeof value.current !== 'object' || value.current === null || typeof value.forecast !== 'object' || value.forecast === null) {
            throw new WeatherError('Tilez Cloud sent something else than the weather');
        }

        this.#answers.set(nameOf(place), { at, value });

        return value;
    }

    /** An answer of Tilez Cloud's; throws with what a user can do about a refusal. */
    async #ask(path: string) : Promise<HostResponse> {
        const response = await this.#host.fetch(`${TILEZ_CLOUD_URL}${path}`, { timeoutMs: SERVICE_TIMEOUT_MS });

        if (!response.ok) {
            throw new WeatherError(await serviceRefusal(response, 'weather'));
        }

        return response;
    }
}

function messageOf(error: unknown) : string {
    return error instanceof Error ? error.message : String(error);
}

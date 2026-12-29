import {
    ENERGY_MARKET_TIME_ZONE,
    ENERGY_PRICE_ZONES,
    isEnergyPriceZone,
    type DataSource,
    type DayAheadPrices,
    type Driver,
    type EnergyPriceZone,
    type Host,
    type PriceSlot,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
} from '@tilez/driver-sdk';
import { dateAfter, localDate } from '@tilez/util';
import { SERVICE_TIMEOUT_MS, serviceRefusal, TILEZ_CLOUD_URL } from './casa_services.ts';
import { tariffReadings, type TariffRead } from './evcc.ts';

// "Tilez energy prices" (docs/specs/public-services.md SV-17, SV-18, SV-20, SV-21): day-ahead
// electricity prices for a zone, from Tilez Cloud's prices service. The server gives the market's prices (EUR/MWh) for today and, once published, tomorrow; this
// driver makes them the price the household pays: per hour (the average of the hour's quarters)
// or per quarter-hour, as the contract has it, then the connection's formula, in EUR/kWh.
//
// - A source reads the prices (a history, for a graph or a sparkline), the price now, the next
//   slot's, the lowest, the highest or the average, over a window: the prices to come (as EVCC's
//   tariffs, EV-10), today, tomorrow, or both.
// - The server's answer is fetched at most every 15 minutes; what a source reads of it is worked
//   out at each refresh, so the price now moves on at the slot's boundary.

/** How long the server's answer is used before it is asked again. */
export const PRICES_MAX_AGE_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
const UNIT = 'EUR/kWh';

export type PriceWindow = 'toCome' | 'today' | 'tomorrow' | 'todayAndTomorrow';
const WINDOWS: readonly PriceWindow[] = ['toCome', 'today', 'tomorrow', 'todayAndTomorrow'];
const READS: readonly TariffRead[] = ['rates', 'current', 'next', 'lowest', 'highest', 'average'];

/** The connection's formula (SV-18): `(spot × multiplier + markup + gridCosts) × (1 + vat / 100)`, spot in EUR/kWh. */
export interface PriceFormula {
    readonly multiplier: number;
    readonly markup: number;
    readonly gridCosts: number;
    readonly vat: number;
}

const numberOr = (value: unknown, fallback: number) : number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/** A market price (EUR/MWh) as the household pays it (EUR/kWh). */
export function pricePaid(spot: number, formula: PriceFormula) : number {
    return ((spot / 1000) * formula.multiplier + formula.markup + formula.gridCosts) * (1 + formula.vat / 100);
}

/**
 * Quarter-hours as hours (SV-21): each hour's price is the average of its quarters, as Elexys'
 * hourly Belpex is. The market's hours start on the UTC hour (its time zone is a whole number of
 * hours from UTC).
 */
export function hourly(slots: readonly PriceSlot[]) : PriceSlot[] {
    const hours = new Map<number, number[]>();
    for (const slot of slots) {
        const hour = Math.floor(slot.start / HOUR_MS) * HOUR_MS;
        hours.set(hour, [...(hours.get(hour) ?? []), slot.value]);
    }

    return [...hours.entries()]
        .sort(([a], [b]) => a - b)
        .map(([start, values]) => ({ start, end: start + HOUR_MS, value: values.reduce((sum, value) => sum + value, 0) / values.length }));
}

/** The slots of a window at `now`; "today" and "tomorrow" are the market's days (SV-13). */
export function slotsIn(slots: readonly PriceSlot[], window: PriceWindow, now: number) : PriceSlot[] {
    if (window === 'toCome') {
        return slots.filter((slot) => slot.end > now);
    }

    const today = localDate(now, ENERGY_MARKET_TIME_ZONE);
    const tomorrow = dateAfter(today);
    const days = window === 'today' ? [today] : window === 'tomorrow' ? [tomorrow] : [today, tomorrow];

    return slots.filter((slot) => days.includes(localDate(slot.start, ENERGY_MARKET_TIME_ZONE)));
}

/** What a source reads of the prices at `now` (SV-17). */
export function priceReadings(slots: readonly PriceSlot[], read: TariffRead, window: PriceWindow, now: number) : Reading[] {
    // The price now and the next slot's do not depend on a window; the prices to come are EVCC's.
    if (read === 'current' || read === 'next' || window === 'toCome') {
        return tariffReadings(slots, read, now);
    }

    const chosen = slotsIn(slots, window, now);
    const last = chosen.at(-1);
    if (!last) {
        return [];
    }

    switch (read) {
        case 'rates':
            return [...chosen.map((slot) => ({ time: slot.start, value: slot.value })), { time: last.end, value: last.value }];
        case 'lowest':
        case 'highest': {
            const best = chosen.reduce((found, slot) => ((read === 'lowest' ? slot.value < found.value : slot.value > found.value) ? slot : found));

            return [{ time: best.start, value: best.value }];
        }
        case 'average': {
            const total = chosen.reduce((sum, slot) => sum + (slot.end - slot.start), 0);

            return [{ value: chosen.reduce((sum, slot) => sum + slot.value * (slot.end - slot.start), 0) / total }];
        }
    }
}

const readOf = (source: SourceOptions) : TariffRead => ((READS as readonly unknown[]).includes(source.read) ? (source.read as TariffRead) : 'rates');
const windowOf = (source: SourceOptions) : PriceWindow => ((WINDOWS as readonly unknown[]).includes(source.window) ? (source.window as PriceWindow) : 'toCome');

class PricesError extends Error {}

export class CasaPricesDriver implements Driver {
    #host!: Host;
    #zone: EnergyPriceZone = 'BE';
    #perHour = true;
    #formula: PriceFormula = { multiplier: 1, markup: 0, gridCosts: 0, vat: 0 };
    #prices: { at: number; answer: DayAheadPrices; slots: PriceSlot[] } | undefined;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        if (!isEnergyPriceZone(config.zone)) {
            throw new Error(`casa-prices: "zone" is required, one of ${Object.keys(ENERGY_PRICE_ZONES).join(', ')}`);
        }
        // No default (QSV-14): suppliers differ, and a wrong guess shows prices no bill has.
        if (config.slots !== 'hour' && config.slots !== 'quarter') {
            throw new Error('casa-prices: "slots" is required: "hour" or "quarter", as your contract prices it (your tariff sheet says: "Belpex H" per hour, "Epex 15\'" per quarter-hour)');
        }

        this.#host = host;
        this.#zone = config.zone;
        this.#perHour = config.slots === 'hour';
        this.#formula = {
            multiplier: numberOr(config.multiplier, 1),
            markup: numberOr(config.markup, 0),
            gridCosts: numberOr(config.gridCosts, 0),
            vat: numberOr(config.vat, 0),
        };
    }

    register(_source: DataSource) : void {}

    async refresh(due: readonly DataSource[]) : Promise<void> {
        try {
            await this.#load();
            // Worked out anew from the prices at each refresh: the price now moves on.
            for (const source of due) {
                this.#host.notify(source);
            }
        } catch (error) {
            for (const source of due) {
                this.#host.fail(source, messageOf(error));
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        return this.#prices ? priceReadings(this.#prices.slots, readOf(source), windowOf(source), Date.now()) : null;
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        return { gives: readOf(options) === 'rates' ? { kind: 'history', unit: UNIT } : { kind: 'number', unit: UNIT }, commands: [] };
    }

    async test() : Promise<TestResult> {
        try {
            const { answer, slots } = await this.#load(true);
            const now = Date.now();
            const today = slotsIn(slots, 'today', now).length;
            const tomorrow = slotsIn(slots, 'tomorrow', now).length;
            const price = priceReadings(slots, 'current', 'toCome', now)[0]?.value;
            const per = this.#perHour ? 'hourly' : 'quarter-hour';

            return {
                ok: true,
                detail: `${ENERGY_PRICE_ZONES[answer.zone]}: ${today} ${per} prices today, ${tomorrow > 0 ? 'tomorrow’s in' : 'tomorrow’s not yet'}${typeof price === 'number' ? `; now ${price.toFixed(4)} ${UNIT}` : ''}. Prices: Energy-Charts (Fraunhofer ISE), ${answer.license || 'CC BY 4.0'}.`,
            };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#prices = undefined;
    }

    /** The server's prices as the household pays them, asked again when older than 15 minutes (or when `fresh`). */
    async #load(fresh = false) : Promise<{ answer: DayAheadPrices; slots: PriceSlot[] }> {
        if (this.#prices && !fresh && Date.now() - this.#prices.at < PRICES_MAX_AGE_MS) {
            return this.#prices;
        }

        const response = await this.#host.fetch(`${TILEZ_CLOUD_URL}/api/services/prices?zone=${encodeURIComponent(this.#zone)}`, { timeoutMs: SERVICE_TIMEOUT_MS });
        if (!response.ok) {
            throw new PricesError(await serviceRefusal(response, 'prices'));
        }

        const answer = (await response.json()) as DayAheadPrices;
        const market = Array.isArray(answer.slots) ? answer.slots : [];
        const slots = (this.#perHour ? hourly(market) : [...market]).map((slot) => ({ ...slot, value: pricePaid(slot.value, this.#formula) }));
        this.#prices = { at: Date.now(), answer, slots };

        return this.#prices;
    }
}

function messageOf(error: unknown) : string {
    return error instanceof Error ? error.message : String(error);
}

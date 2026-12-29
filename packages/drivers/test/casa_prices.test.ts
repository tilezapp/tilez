import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, DayAheadPrices, PriceSlot } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { CasaPricesDriver, hourly, PRICES_MAX_AGE_MS, priceReadings, pricePaid, slotsIn } from '../src/casa_prices.ts';
import { TILEZ_CLOUD_URL } from '../src/casa_services.ts';
import { checkDriverConfig } from '../src/config.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';

// "Tilez energy prices" (public-services.md SV-17, SV-18, SV-20, SV-21), against a stand-in for the
// public server's prices service.

// Always Tilez Cloud (issue #45); the requests go to the test host's stand-in, not there.
const SERVER = TILEZ_CLOUD_URL;
const QUARTER = 15 * 60_000;
const HOUR = 60 * 60_000;
/** Midnight in Brussels (CET, +01:00) of 2026-10-29. */
const OCT_29 = Date.parse('2026-10-29T00:00:00+01:00');
/** 16:20 that day, in the slot from 16:15. */
const NOW = Date.parse('2026-10-29T16:20:00+01:00');

/** `days` of quarters from midnight on the 29th, priced (EUR/MWh) by `price` of their index. */
function quarters(days: number, price: (index: number) => number = (index) => 100 + index) : PriceSlot[] {
    return Array.from({ length: days * 96 }, (_, index) => ({ start: OCT_29 + index * QUARTER, end: OCT_29 + (index + 1) * QUARTER, value: price(index) }));
}

const answerOf = (slots: PriceSlot[]) : DayAheadPrices => ({ zone: 'BE', unit: 'EUR/MWh', license: 'CC BY 4.0 from Bundesnetzagentur | SMARD.de', slots });
const CONFIG = { zone: 'BE', slots: 'quarter' };
const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...options });

async function started(config: Record<string, unknown> = CONFIG, respond: () => RecordedResponse = () => ({ body: JSON.stringify(answerOf(quarters(2))) })) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS['casa-prices'], config, http: () => respond() });
    const driver = new CasaPricesDriver();
    await driver.init(config, test.host);

    return { driver, test };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('Tilez energy prices: the price paid', () => {
    it('applies the formula to the market price in EUR/kWh', () => {
        // Luminus' "0.1019 × Belpex H + 1.9741" c€/kWh is 1.019 × spot + 0.019741 EUR/kWh, then 6 % VAT.
        expect(pricePaid(100, { multiplier: 1.019, markup: 0.019741, gridCosts: 0, vat: 6 })).toBeCloseTo((0.1019 + 0.019741) * 1.06, 10);
        expect(pricePaid(-20, { multiplier: 1, markup: 0, gridCosts: 0.05, vat: 0 })).toBeCloseTo(0.03, 10);
    });

    it('makes hours of quarters, each the average of its four (SV-21)', () => {
        const hours = hourly(quarters(1).slice(0, 8));
        expect(hours).toEqual([
            { start: OCT_29, end: OCT_29 + HOUR, value: 101.5 },
            { start: OCT_29 + HOUR, end: OCT_29 + 2 * HOUR, value: 105.5 },
        ]);
    });
});

describe('Tilez energy prices: what a source reads (SV-17)', () => {
    const slots = quarters(2);

    it('takes today and tomorrow as Brussels days', () => {
        expect(slotsIn(slots, 'today', NOW)).toHaveLength(96);
        expect(slotsIn(slots, 'tomorrow', NOW)[0]?.start).toBe(Date.parse('2026-10-30T00:00:00+01:00'));
        expect(slotsIn(slots, 'todayAndTomorrow', NOW)).toHaveLength(192);
        // From 16:15, the slot in progress: 31 left today, and tomorrow's 96.
        expect(slotsIn(slots, 'toCome', NOW)).toHaveLength(31 + 96);
        // Before tomorrow's are published, tomorrow has none.
        expect(slotsIn(quarters(1), 'tomorrow', NOW)).toEqual([]);
    });

    it('reads the price now and the next whatever the window', () => {
        expect(priceReadings(slots, 'current', 'today', NOW)).toEqual([{ time: OCT_29 + 65 * QUARTER, value: 165 }]);
        expect(priceReadings(slots, 'next', 'tomorrow', NOW)).toEqual([{ time: OCT_29 + 66 * QUARTER, value: 166 }]);
    });

    it('reads the prices, the lowest, the highest and the average over a window', () => {
        const today = priceReadings(slots, 'rates', 'today', NOW);
        expect(today).toHaveLength(97);
        expect(today[0]).toEqual({ time: OCT_29, value: 100 });
        expect(today.at(-1)).toEqual({ time: Date.parse('2026-10-30T00:00:00+01:00'), value: 195 });

        expect(priceReadings(slots, 'lowest', 'today', NOW)).toEqual([{ time: OCT_29, value: 100 }]);
        expect(priceReadings(slots, 'lowest', 'toCome', NOW)).toEqual([{ time: OCT_29 + 65 * QUARTER, value: 165 }]);
        expect(priceReadings(slots, 'highest', 'tomorrow', NOW)).toEqual([{ time: OCT_29 + 191 * QUARTER, value: 291 }]);
        expect(priceReadings(slots, 'average', 'today', NOW)).toEqual([{ value: 147.5 }]);
        expect(priceReadings(quarters(1), 'average', 'tomorrow', NOW)).toEqual([]);
    });
});

describe('Tilez energy prices: the driver', () => {
    it('asks the server for its zone, and gives the prices paid per quarter or per hour', async () => {
        const { driver, test } = await started({ ...CONFIG, slots: 'hour', multiplier: 1, markup: 0.01, vat: 6 });
        const now = source('now', { read: 'current' });
        const today = source('today', { read: 'rates', window: 'today' });
        await driver.refresh([now, today]);

        expect(test.requests.map((request) => request.url)).toEqual([`${SERVER}/api/services/prices?zone=BE`]);
        expect(test.notified).toEqual(['now', 'today']);
        // 16:00 to 17:00: quarters 64 to 67, priced 164 to 167, average 165.5 EUR/MWh.
        const [reading] = (await driver.read(now)) ?? [];
        expect(reading?.time).toBe(OCT_29 + 16 * HOUR);
        expect(reading?.value).toBeCloseTo((0.1655 + 0.01) * 1.06, 10);
        expect(await driver.read(today)).toHaveLength(25);
    });

    it('asks the server again only after 15 minutes', async () => {
        const { driver, test } = await started();
        const now = source('now', { read: 'current' });
        await driver.refresh([now]);
        vi.setSystemTime(NOW + PRICES_MAX_AGE_MS - 1000);
        await driver.refresh([now]);
        expect(test.requests).toHaveLength(1);
        // The price now moved on without asking.
        expect((await driver.read(now))?.[0]?.value).toBeCloseTo(0.165 + 0.001, 10);

        vi.setSystemTime(NOW + PRICES_MAX_AGE_MS + 1000);
        await driver.refresh([now]);
        expect(test.requests).toHaveLength(2);
    });

    it('says what is wrong in words a user can act on', async () => {
        const refused = await started(CONFIG, () => ({ status: 429, body: '{"error":"Too many requests from this address; try again in a minute."}' }));
        await refused.driver.refresh([source('now', { read: 'current' })]);
        expect(refused.test.failures).toEqual([{ sourceId: 'now', reason: 'Too many requests from this address; try again in a minute.' }]);

        const local = await started(CONFIG, () => ({ status: 404, body: '{"error":"not found"}' }));
        expect(await local.driver.test()).toEqual({ ok: false, reason: 'This Tilez Hub has no prices service: Tilez Cloud has.' });
    });

    it('tests the connection, crediting the prices\' source', async () => {
        const { driver } = await started({ ...CONFIG, slots: 'hour' });
        const result = await driver.test();
        expect(result).toEqual({ ok: true, detail: expect.stringMatching(/^Belgium: 24 hourly prices today, tomorrow’s in; now 0\.1655 EUR\/kWh\. Prices: Energy-Charts \(Fraunhofer ISE\), CC BY 4\.0/) });
    });

    it('needs the slots chosen, with no default (QSV-14)', async () => {
        await expect(new CasaPricesDriver().init({ ...CONFIG, slots: undefined }, createTestHost().host)).rejects.toThrow(/"slots" is required/);
        expect(checkDriverConfig('casa-prices', { ...CONFIG, slots: undefined })).not.toEqual([]);
        expect(checkDriverConfig('casa-prices', { ...CONFIG, zone: 'ES' })).not.toEqual([]);
        expect(checkDriverConfig('casa-prices', CONFIG)).toEqual([]);
    });

    it('reaches only Tilez Cloud, whatever server a connection from before names (issue #45)', async () => {
        expect(BUILT_IN_MANIFESTS['casa-prices'].permissions).toEqual({ hosts: ['cloud.tilezapp.com'], configHosts: [], ws: false, tcp: false });
        expect(checkDriverConfig('casa-prices', { ...CONFIG, server: 'https://elsewhere.test' })).toEqual([]);
    });
});

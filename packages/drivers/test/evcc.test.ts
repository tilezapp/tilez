import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, HostFetchInit } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { checkArgument, EvccDriver, hasSmartMode, parseRates, partsOf, TARIFF_MAX_AGE_MS, tariffReadings, unitOf } from '../src/evcc.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import newStateFixture from './fixtures/evcc/state-0.318.json' with { type: 'json' };
import stateFixture from './fixtures/evcc/state.json' with { type: 'json' };
import tariffFixture from './fixtures/evcc/tariff-grid.json' with { type: 'json' };

// The EVCC driver (docs/specs/evcc-driver.md), against a real instance's state and grid tariff
// as they were on 2026-10-22 (EVCC 0.315.0; the configuration's parts left out), and its state on
// 2026-10-25 (EVCC 0.318.0, with the modes renamed in 0.316). The meter readings, what was charged
// and the cars are made up.

const STATE = JSON.stringify(stateFixture);
const TARIFF = JSON.stringify(tariffFixture);
const BASE = 'http://evcc.test:7070';
/** Between the fixture's second and third slot (12:15 to 12:30 and 12:30 to 12:45, +02:00). */
const NOW = Date.parse('2026-10-22T12:20:00+02:00');
const WALLBOX = 'loadpoints/@db:34';

const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...options });

interface Call {
    method: string;
    url: string;
    init: HostFetchInit;
}

/** The test host with EVCC's answers: the state, the grid tariff, 404 for other tariffs, 200 for commands. */
function evccHost(config: Record<string, unknown> = { url: BASE }, answer?: (call: Call) => RecordedResponse | undefined) {
    const calls: Call[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.evcc,
        config,
        http: (url, init) => {
            const call = { method: init.method ?? 'GET', url, init };
            calls.push(call);
            const special = answer?.(call);
            if (special) {
                return special;
            }
            const path = url.slice(BASE.length);
            if (call.method === 'GET' && path === '/api/state') {
                return { body: STATE };
            }
            if (call.method === 'GET' && path === '/api/tariff/grid') {
                return { body: TARIFF };
            }
            if (call.method === 'GET' && path.startsWith('/api/tariff/')) {
                return { status: 404, body: '{"error":"tariff not available"}' };
            }

            return { body: '"ok"' };
        },
    });

    return { host: test.host, test, calls, commands: () => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.url.slice(BASE.length)}`) };
}

async function started(config?: Record<string, unknown>, answer?: (call: Call) => RecordedResponse | undefined) {
    const fake = evccHost(config, answer);
    const driver = new EvccDriver();
    await driver.init(config ?? { url: BASE }, fake.host);

    return { driver, ...fake };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('EVCC: the state\'s parts and values (EV-4 to EV-8)', () => {
    it('lists every part that has values, the usual ones first, named as EVCC names them', () => {
        const parts = partsOf(stateFixture as Record<string, unknown>);
        const labels = parts.map((part) => `${part.path} = ${part.label}`);

        expect(labels.slice(0, 4)).toEqual(['site = Site', 'grid = Grid', 'pv/@db:23 = PV Roof', `${WALLBOX} = Loadpoint Wallbox`]);
        expect(labels).toContain('vehicles/db:27 = Vehicle City car');
        expect(labels).toContain('statistics/thisYear = Statistics This Year');
        expect(labels).toContain(`${WALLBOX}/planStrategy = Loadpoint Wallbox · Plan Strategy`);
        // Lists of lists (the forecasts) have no values of their own.
        expect(parts.some((part) => part.path.startsWith('forecast'))).toBe(false);
    });

    it('gives units by the value\'s name, the currency the instance\'s', () => {
        expect(['chargePower', 'powers/0', 'enableThreshold', 'limitSoc', 'chargeCurrents/2', 'chargeVoltages/0', 'energy', 'sessionEnergy', 'tariffGrid', 'sessionPrice', 'avgCo2', 'connectedDuration', 'vehicleRange', 'title'].map((name) => unitOf(name, 'EUR')))
            .toEqual(['W', 'W', 'W', '%', 'A', 'V', 'kWh', 'Wh', 'EUR/kWh', 'EUR', 'g/kWh', 's', 'km', undefined]);
    });

    it('reads a value, an item of a list of numbers, a whole part, with one request for every source', async () => {
        const { driver, test, calls } = await started();
        const sources = [
            source('power', { part: WALLBOX, value: 'chargePower' }),
            source('mode', { part: WALLBOX, value: 'mode' }),
            source('l3', { part: 'grid', value: 'currents/2' }),
            source('home', { part: 'site', value: 'homePower' }),
            source('car', { part: 'vehicles/db:27' }),
            source('price', { part: 'statistics/30d', value: 'avgPrice' }),
        ];
        sources.forEach((each) => driver.register(each));

        await driver.refresh(sources);

        expect(calls.map((call) => call.url)).toEqual([`${BASE}/api/state`]);
        expect(test.notified).toEqual(['power', 'mode', 'l3', 'home', 'car', 'price']);
        expect(await driver.read(sources[0]!)).toEqual([{ value: 0 }]);
        expect(await driver.read(sources[1]!)).toEqual([{ value: 'pv' }]);
        expect(await driver.read(sources[2]!)).toEqual([{ value: stateFixture.grid.currents[2] }]);
        expect(await driver.read(sources[3]!)).toEqual([{ value: stateFixture.homePower }]);
        expect(await driver.read(sources[4]!)).toEqual([{ value: { title: 'City car', icon: 'car', capacity: 60, repeatingPlans: null } }]);
        expect(await driver.read(sources[5]!)).toEqual([{ value: stateFixture.statistics['30d'].avgPrice }]);
    });

    it('fails a source whose part or value is not there, and a refresh that cannot read the state', async () => {
        const { driver, test } = await started();
        const gone = source('gone', { part: 'loadpoints/@db:99', value: 'mode' });
        const typo = source('typo', { part: WALLBOX, value: 'chargePowr' });
        driver.register(gone);
        driver.register(typo);

        await driver.refresh([gone, typo]);
        expect(test.failures).toEqual([
            { sourceId: 'gone', reason: 'EVCC has no loadpoints/@db:99 now' },
            { sourceId: 'typo', reason: `${WALLBOX} has no value chargePowr` },
        ]);

        const down = await started(undefined, (call) => (call.url.endsWith('/api/state') ? { status: 502, body: 'Bad Gateway' } : undefined));
        const power = source('power', { part: 'grid', value: 'power' });
        down.driver.register(power);
        await down.driver.refresh([power]);
        expect(down.test.failures).toEqual([{ sourceId: 'power', reason: '/api/state answered 502: Bad Gateway' }]);
    });

    it('finds a loadpoint by its name, wherever it is in the list', async () => {
        const moved = { ...stateFixture, loadpoints: [{ name: 'db:40', title: 'Garage', mode: 'off' }, ...stateFixture.loadpoints] };
        const { driver } = await started(undefined, (call) => (call.url.endsWith('/api/state') ? { body: JSON.stringify(moved) } : undefined));
        const mode = source('mode', { part: WALLBOX, value: 'mode' });
        driver.register(mode);
        await driver.refresh([mode]);

        expect(await driver.read(mode)).toEqual([{ value: 'pv' }]);
        await driver.command('mode', 'now', mode);
    });
});

describe('EVCC: prices (EV-9 to EV-12)', () => {
    const rates = parseRates(tariffFixture);

    it('reads the rates in time order', () => {
        expect(rates).toHaveLength(8);
        expect(rates[0]).toEqual({ start: Date.parse('2026-10-22T12:00:00+02:00'), end: Date.parse('2026-10-22T12:15:00+02:00'), value: tariffFixture.rates[0]!.value });
        expect(parseRates({ rates: [{ start: 'nope', end: 'x', value: 1 }, 'x'] })).toEqual([]);
    });

    it('gives the prices to come, the price now, the next, the lowest, the highest and the average', () => {
        const at = (time: string) : number => Date.parse(`2026-10-22T${time}:00+02:00`);
        const [, second, third, , fifth] = tariffFixture.rates.map((rate) => rate.value);

        const coming = tariffReadings(rates, 'rates', NOW);
        // From the slot that runs now, one reading at each start, and the last slot's end.
        expect(coming).toHaveLength(8);
        expect(coming[0]).toEqual({ time: at('12:15'), value: second });
        expect(coming.at(-1)).toEqual({ time: at('14:00'), value: tariffFixture.rates[7]!.value });

        expect(tariffReadings(rates, 'current', NOW)).toEqual([{ time: at('12:15'), value: second }]);
        expect(tariffReadings(rates, 'next', NOW)).toEqual([{ time: at('12:30'), value: third }]);
        expect(tariffReadings(rates, 'lowest', NOW)).toEqual([{ time: at('13:00'), value: fifth }]);
        expect(tariffReadings(rates, 'highest', NOW)).toEqual([{ time: at('12:15'), value: second }]);

        // By time: the slot now counts for its 10 minutes left.
        const minutes = [10, 15, 15, 15, 15, 15, 15];
        const values = tariffFixture.rates.slice(1).map((rate) => rate.value);
        const average = values.reduce((sum, value, index) => sum + value * minutes[index]!, 0) / minutes.reduce((sum, each) => sum + each, 0);
        expect(tariffReadings(rates, 'average', NOW)[0]!.value).toBeCloseTo(average, 12);

        // After the last slot: nothing.
        expect(tariffReadings(rates, 'current', at('15:00'))).toEqual([]);
        expect(tariffReadings(rates, 'rates', at('15:00'))).toEqual([]);
    });

    it('fetches a tariff once a minute for every source of it, and the price now moves on with the clock', async () => {
        const { driver, calls, test } = await started();
        const now = source('now', { tariff: 'grid', read: 'current' });
        const coming = source('coming', { tariff: 'grid' });
        driver.register(now);
        driver.register(coming);

        await driver.refresh([now, coming]);
        expect(calls.map((call) => call.url)).toEqual([`${BASE}/api/tariff/grid`]);
        expect(test.notified).toEqual(['now', 'coming']);
        expect((await driver.read(coming))!.length).toBe(8);

        // Within the minute: not fetched again.
        vi.setSystemTime(NOW + TARIFF_MAX_AGE_MS - 1_000);
        await driver.refresh([now]);
        expect(calls).toHaveLength(1);

        // Later: fetched again; the price now is the next slot's, from the same rates.
        vi.setSystemTime(NOW + 15 * 60_000);
        await driver.refresh([now]);
        expect(calls).toHaveLength(2);
        expect(await driver.read(now)).toEqual([{ time: Date.parse('2026-10-22T12:30:00+02:00'), value: tariffFixture.rates[2]!.value }]);
    });

    it('fails a source of a tariff the instance has not, in EVCC\'s words', async () => {
        const { driver, test } = await started();
        const co2 = source('co2', { tariff: 'co2', read: 'current' });
        driver.register(co2);

        await driver.refresh([co2]);

        expect(test.failures).toEqual([{ sourceId: 'co2', reason: '/api/tariff/co2 answered 404: tariff not available' }]);
        expect(await driver.read(co2)).toBeNull();
    });
});

describe('EVCC: commands (EV-13 to EV-18)', () => {
    it('sets a loadpoint\'s mode by its number from 1, then reads the state again and notifies', async () => {
        const { driver, commands, calls, test } = await started();
        const mode = source('mode', { part: WALLBOX, value: 'mode' });
        driver.register(mode);

        expect(await driver.command('mode', 'now', mode)).toBe(true);

        expect(commands()).toEqual(['POST /api/loadpoints/1/mode/now']);
        expect(calls.at(-1)!.url).toBe(`${BASE}/api/state`);
        expect(test.notified).toEqual(['mode']);
    });

    it('checks the argument before anything is sent', async () => {
        const { driver, commands } = await started();
        const wallbox = source('wallbox', { part: WALLBOX });

        await expect(driver.command('mode', 'smart', wallbox)).rejects.toThrow('Charge mode takes off, now, minpv, pv, not smart');
        await expect(driver.command('limitsoc', 120, wallbox)).rejects.toThrow('Charge limit takes a number from 0 to 100, not 120');
        await expect(driver.command('phases', 2, wallbox)).rejects.toThrow('Phases takes 0, 1, 3, not 2');
        await expect(driver.command('maxcurrent', 'lots', wallbox)).rejects.toThrow('takes a number, not lots');
        expect(commands()).toEqual([]);

        expect(checkArgument({ kind: 'number', min: 0 }, '16')).toEqual({ ok: true, text: '16' });
        expect(checkArgument({ kind: 'text' }, undefined)).toEqual({ ok: false, reason: 'takes a text' });
    });

    it('sends each kind of command to its path: a loadpoint\'s, a vehicle\'s, the site\'s, and removals', async () => {
        const { driver, commands } = await started();
        const wallbox = source('wallbox', { part: WALLBOX });
        const car = source('car', { part: 'vehicles/db:27' });
        const site = source('site', { part: 'site' });

        await driver.command('limitsoc', 80, wallbox);
        await driver.command('phases', 1, wallbox);
        await driver.command('enablethreshold', -1500, wallbox);
        await driver.command('vehicle', 'db:35', wallbox);
        await driver.command('removevehicle', undefined, wallbox);
        await driver.command('smartcostlimit', '0.15', wallbox);
        await driver.command('removesmartcostlimit', undefined, wallbox);
        await driver.command('minsoc', 30, car);
        await driver.command('mode', 'pv', car);
        await driver.command('buffersoc', 50, site);
        await driver.command('batterydischargecontrol', 'false', site);

        expect(commands()).toEqual([
            'POST /api/loadpoints/1/limitsoc/80',
            'POST /api/loadpoints/1/phases/1',
            'POST /api/loadpoints/1/enable/threshold/-1500',
            'POST /api/loadpoints/1/vehicle/db%3A35',
            'DELETE /api/loadpoints/1/vehicle',
            'POST /api/loadpoints/1/smartcostlimit/0.15',
            'DELETE /api/loadpoints/1/smartcostlimit',
            'POST /api/vehicles/db%3A27/minsoc/30',
            'POST /api/vehicles/db%3A27/mode/pv',
            'POST /api/buffersoc/50',
            'POST /api/batterydischargecontrol/false',
        ]);
    });

    it('switches a boolean that a command sets with on and off, for a switch tile', async () => {
        const { driver, commands } = await started();

        expect(await driver.command('on', undefined, source('boost', { part: WALLBOX, value: 'batteryBoost' }))).toBe(true);
        expect(await driver.command('off', undefined, source('control', { part: 'site', value: 'batteryDischargeControl' }))).toBe(true);
        // Not a boolean a command sets.
        expect(await driver.command('on', undefined, source('charging', { part: WALLBOX, value: 'charging' }))).toBe(false);

        expect(commands()).toEqual(['POST /api/loadpoints/1/batteryboost/true', 'POST /api/batterydischargecontrol/false']);
    });

    it('takes no commands it does not know, nor any for a part without them', async () => {
        const { driver, commands } = await started();

        expect(await driver.command('reboot', undefined, source('wallbox', { part: WALLBOX }))).toBe(false);
        expect(await driver.command('mode', 'now', source('grid', { part: 'grid' }))).toBe(false);
        expect(await driver.command('mode', 'now', source('price', { tariff: 'grid' }))).toBe(false);
        expect(commands()).toEqual([]);
    });

    it('gives EVCC\'s own words when it refuses a command', async () => {
        const { driver } = await started(undefined, (call) => (call.method === 'POST' ? { status: 400, body: '{"error":"invalid value: now"}' } : undefined));

        await expect(driver.command('mode', 'now', source('wallbox', { part: WALLBOX }))).rejects.toThrow('POST /api/loadpoints/1/mode/now answered 400: invalid value: now');
    });

    it('logs in with the admin password when EVCC asks for it, and keeps the cookie (EV-1)', async () => {
        let loggedIn = false;
        const { driver, calls, commands } = await started({ url: BASE, password: 'secret' }, (call) => {
            if (call.url.endsWith('/api/auth/login')) {
                loggedIn = JSON.parse(String(call.init.body)).password === 'secret';

                return loggedIn ? { headers: { 'Set-Cookie': 'auth=abc.def; Path=/; HttpOnly; SameSite=Strict' }, body: '' } : { status: 401, body: '' };
            }

            return call.method === 'POST' && call.init.headers?.cookie !== 'auth=abc.def' ? { status: 401, body: '' } : undefined;
        });
        const wallbox = source('wallbox', { part: WALLBOX });

        await driver.command('mode', 'off', wallbox);
        await driver.command('mode', 'pv', wallbox);

        expect(loggedIn).toBe(true);
        expect(commands()).toEqual(['POST /api/loadpoints/1/mode/off', 'POST /api/auth/login', 'POST /api/loadpoints/1/mode/off', 'POST /api/loadpoints/1/mode/pv']);
        expect(calls.filter((call) => call.url.endsWith('/api/auth/login'))).toHaveLength(1);
    });

    it('says so when it is asked to log in without a password, or the password is wrong', async () => {
        const refusing = (call: Call) : RecordedResponse | undefined => (call.method === 'POST' ? { status: 401, body: '' } : undefined);
        const without = await started(undefined, refusing);
        await expect(without.driver.command('mode', 'off', source('wallbox', { part: WALLBOX }))).rejects.toThrow('answered 401');

        const wrong = await started({ url: BASE, password: 'nope' }, refusing);
        await expect(wrong.driver.command('mode', 'off', source('wallbox', { part: WALLBOX }))).rejects.toThrow('EVCC refused the admin password');
    });
});

describe('EVCC 0.316 and later: smart mode and always charge (EV-13, EV-14)', () => {
    // The same instance on 2026-10-25 (EVCC 0.318.0), its configuration's parts left out.
    const NEW_STATE = JSON.stringify(newStateFixture);
    const onNew = (call: Call) : RecordedResponse | undefined => (call.method === 'GET' && call.url.endsWith('/api/state') ? { body: NEW_STATE } : undefined);
    const wallbox = source('wallbox', { part: WALLBOX });
    const car = source('car', { part: 'vehicles/db:27' });

    it('tells the new modes by the loadpoints\' alwaysCharge, else by the version', () => {
        expect(hasSmartMode(newStateFixture as Record<string, unknown>)).toBe(true);
        expect(hasSmartMode(stateFixture as Record<string, unknown>)).toBe(false);
        expect(hasSmartMode({ version: '0.316.0', loadpoints: [] })).toBe(true);
        expect(hasSmartMode({ version: '0.315.2' })).toBe(false);
        expect(hasSmartMode({})).toBe(false);
    });

    it('reads the mode as EVCC gives it now, and offers Off, Smart and Fast, with always charge apart', async () => {
        const { driver } = await started(undefined, onNew);
        const mode = source('mode', { part: WALLBOX, value: 'mode' });
        driver.register(mode);
        await driver.refresh([mode]);
        expect(await driver.read(mode)).toEqual([{ value: 'smart' }]);

        const commands = (await driver.describeSource({ part: WALLBOX })).commands;
        expect(commands.find((command) => command.name === 'mode')!.argument).toEqual({ kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'smart', label: 'Smart' }, { value: 'now', label: 'Fast' }] });
        expect(commands.find((command) => command.name === 'alwayscharge')!.argument!.values!.map((each) => each.value)).toEqual(['off', 'on', 'once']);
        expect(commands.map((command) => command.name)).toEqual(expect.arrayContaining(['solarshare', 'batteryboostlimit', 'smartfeedinprioritylimit', 'removesmartfeedinprioritylimit']));
        expect((await driver.describeSource({ part: 'vehicles/db:27' })).commands.map((command) => command.name)).toEqual(['mode', 'removemode', 'limitsoc', 'minsoc', 'alwayscharge', 'removealwayscharge']);
        expect((await driver.describeSource({ part: 'site' })).commands.map((command) => command.name)).toContain('gridexportlimit');
    });

    it('sends the new commands, and still sends pv and minpv from tiles made before', async () => {
        const { driver, commands } = await started(undefined, onNew);

        await driver.command('mode', 'smart', wallbox);
        await driver.command('mode', 'pv', wallbox);
        await driver.command('mode', 'minpv', car);
        await driver.command('alwayscharge', 'once', wallbox);
        await driver.command('solarshare', 0.5, wallbox);
        await driver.command('alwayscharge', 'on', car);
        await driver.command('removealwayscharge', undefined, car);
        await driver.command('removemode', undefined, car);
        await driver.command('gridexportlimit', 2500, source('site', { part: 'site' }));

        expect(commands()).toEqual([
            'POST /api/loadpoints/1/mode/smart',
            'POST /api/loadpoints/1/mode/pv',
            'POST /api/vehicles/db%3A27/mode/minpv',
            'POST /api/loadpoints/1/alwayscharge/once',
            'POST /api/loadpoints/1/solarshare/0.5',
            'POST /api/vehicles/db%3A27/alwayscharge/on',
            'DELETE /api/vehicles/db%3A27/alwayscharge',
            'DELETE /api/vehicles/db%3A27/mode',
            'POST /api/gridexportlimit/2500',
        ]);
    });

    it('checks the new arguments, and offers none of it to an instance before 0.316', async () => {
        const { driver, commands } = await started(undefined, onNew);
        await expect(driver.command('mode', 'auto', wallbox)).rejects.toThrow('Charge mode takes off, smart, now, not auto');
        await expect(driver.command('alwayscharge', 'once', car)).rejects.toThrow('Always charge takes off, on, not once');
        await expect(driver.command('solarshare', 2, wallbox)).rejects.toThrow('takes a number from 0 to 1, not 2');
        expect(commands()).toEqual([]);

        const old = await started();
        expect(await old.driver.command('alwayscharge', 'on', wallbox)).toBe(false);
        expect(await old.driver.command('removemode', undefined, car)).toBe(false);
        await expect(old.driver.command('mode', 'smart', wallbox)).rejects.toThrow('Charge mode takes off, now, minpv, pv, not smart');
        expect(old.commands()).toEqual([]);
    });

    it('tests the connection with the new version', async () => {
        const { driver } = await started(undefined, onNew);
        expect(await driver.test()).toEqual({ ok: true, detail: 'EVCC 0.318.0: one loadpoint, 2 vehicles.' });
    });
});

describe('EVCC: in the editor (EV-2, EV-7, EV-9, EV-16, EV-19)', () => {
    it('lists the parts, a part\'s values with their units, and the tariffs the instance has', async () => {
        const { driver } = await started();

        const parts = await driver.choices('part', {});
        expect(parts[3]).toMatchObject({ value: WALLBOX, label: 'Loadpoint Wallbox' });
        expect(parts[3]!.offers).toEqual(expect.arrayContaining(['record', 'number', 'onOff', 'text']));

        const values = await driver.choices('value', { part: WALLBOX });
        expect(values.find((value) => value.value === 'chargePower')).toEqual({ value: 'chargePower', label: 'chargePower', detail: '0 W', gives: { kind: 'number', unit: 'W' } });
        expect(values.find((value) => value.value === 'chargeCurrents/1')).toMatchObject({ gives: { kind: 'number', unit: 'A' } });
        expect(values.find((value) => value.value === 'mode')).toMatchObject({ detail: 'pv', gives: { kind: 'text' } });
        await expect(driver.choices('value', {})).rejects.toThrow('choose a part first');

        expect(await driver.choices('tariff', {})).toEqual([
            { value: 'grid', label: 'Buying from the grid', detail: `now ${Math.round(tariffFixture.rates[1]!.value * 100) / 100} EUR/kWh`, gives: { kind: 'history', unit: 'EUR/kWh' } },
        ]);
    });

    it('describes what a source gives and the commands it takes, the mode as a list', async () => {
        const { driver } = await started();

        const wallbox = await driver.describeSource({ part: WALLBOX });
        expect(wallbox.gives).toEqual({ kind: 'record' });
        expect(wallbox.commands.find((command) => command.name === 'mode')).toEqual({
            name: 'mode',
            label: 'Charge mode',
            argument: { kind: 'text', values: [{ value: 'off', label: 'Off' }, { value: 'now', label: 'Fast' }, { value: 'minpv', label: 'Min + Solar' }, { value: 'pv', label: 'Solar' }] },
        });
        expect(wallbox.commands.find((command) => command.name === 'vehicle')!.argument!.values).toEqual([{ value: 'db:27', label: 'City car' }, { value: 'db:35', label: 'Family car' }]);

        const boost = await driver.describeSource({ part: WALLBOX, value: 'batteryBoost' });
        expect(boost.gives).toEqual({ kind: 'onOff' });
        expect(boost.commands.slice(0, 2).map((command) => command.name)).toEqual(['on', 'off']);

        expect(await driver.describeSource({ part: 'grid', value: 'power' })).toEqual({ gives: { kind: 'number', unit: 'W' }, commands: [] });
        expect((await driver.describeSource({ part: 'vehicles/db:27' })).commands.map((command) => command.name)).toEqual(['mode', 'limitsoc', 'minsoc']);
        expect(await driver.describeSource({ tariff: 'grid' })).toEqual({ gives: { kind: 'history', unit: 'EUR/kWh' }, commands: [] });
        expect(await driver.describeSource({ tariff: 'feedin', read: 'lowest' })).toEqual({ gives: { kind: 'number', unit: 'EUR/kWh' }, commands: [] });
    });

    it('tests the connection: the version, the loadpoints and vehicles', async () => {
        const { driver } = await started();
        expect(await driver.test()).toEqual({ ok: true, detail: 'EVCC 0.315.0: one loadpoint, 2 vehicles.' });

        const down = await started(undefined, () => ({ status: 404, body: '404 page not found' }));
        expect(await down.driver.test()).toEqual({ ok: false, reason: '/api/state answered 404: 404 page not found' });
    });

    it('takes the instance\'s address with or without /api and a trailing slash, and refuses one that is not http', async () => {
        const fake = evccHost({ url: `${BASE}/api/` });
        const driver = new EvccDriver();
        await driver.init({ url: `${BASE}/api/` }, fake.host);
        await driver.test();
        expect(fake.calls[0]!.url).toBe(`${BASE}/api/state`);

        await expect(new EvccDriver().init({ url: 'evcc.local' }, fake.host)).rejects.toThrow('"url" is required');
    });
});

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TimeSeriesDB } from '@tilez/iridium-ts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource, Reading } from '@tilez/driver-sdk';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { AmbientWeatherDriver } from '@tilez/drivers';
import { signatureOf } from '@tilez/drivers/signature';
import type { DriverEvents, DriverLink } from '@tilez/runtime';
import { createDashboardStore, createSecretStore, type DashboardStore } from '@tilez/server-core';
import { createHistory } from '../../src/logging/history.ts';
import { numberOf } from '../../src/logging/logger.ts';
import { createLoggingModule, type LoggingModule } from '../../src/logging/logging_module.ts';
import { createLoggingStore, DEFAULT_LOGGING, LOGGING_SECRETS, type LoggedConnection } from '../../src/logging/logging_store.ts';
import { dashboardOf, dashboardText, HUBITAT, withDashboardValues } from './support.ts';

const T0 = Date.parse('2026-11-13T10:00:00Z');
const kitchen = { connection: 'Hubitat', params: { tagValue: '7', attribute: 'temperature' } };
const mode = { connection: 'Hubitat', params: { tagValue: '7', attribute: 'mode' } };
const humidity = { connection: 'Hubitat', params: { tagValue: '8', attribute: 'humidity' } };

/** What the stand-in system gives, by attribute. */
const SYSTEM: Readonly<Record<string, unknown>> = { temperature: 21.5, mode: 'heat', humidity: '48' };

/** Stand-in drivers: each answers a refresh from SYSTEM; their starts and calls are counted. */
class FakeDrivers {
    readonly calls: { connection: string; sourceIds: string[] }[] = [];
    readonly started: { id: string; connection: LoggedConnection }[] = [];

    start = (id: string, connection: LoggedConnection, sources: readonly DataSource[], events: DriverEvents) : DriverLink => {
        this.started.push({ id, connection });

        return {
            refresh: async (sourceIds) => {
                this.calls.push({ connection: id, sourceIds: [...sourceIds] });

                for (const sourceId of sourceIds) {
                    const source = sources.find((each) => each.id === sourceId);
                    const readings: Reading[] = [{ value: SYSTEM[String(source?.attribute)] }];

                    events.readings(sourceId, readings);
                }
            },
            dispose() {},
        };
    };
}

/** Lets the module's queued changes and the drivers' answers settle. */
const settle = () : Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('the logging module (data-logging step 1)', () => {
    let dir: string;
    let dashboards: DashboardStore;
    let db: TimeSeriesDB;
    let drivers: FakeDrivers;
    let logged: string[];
    let module: LoggingModule | undefined;
    /** The time the module and its history see. */
    let clock = T0;

    const start = async () : Promise<LoggingModule> => {
        module = createLoggingModule({
            store: createLoggingStore(dir),
            dashboards,
            history: createHistory(db, { now: () => clock }),
            startDriver: drivers.start,
            log: (message) => logged.push(message),
            now: () => clock,
            tickMs: 0,
            timers: false,
        });
        await module.start();

        return module;
    };

    /**
     * A dashboard saved on the hub, with its values logged as a hub logged them by itself before
     * issue #49 (DL-4): what most tests start from.
     */
    const saveLogged = async (name: string, text: string) : Promise<void> => {
        const store = createLoggingStore(dir);

        await dashboards.save(name, text, 'new');
        await store.write(withDashboardValues(await store.read(), name, dashboardOf(text)));
    };

    /** One round of the runtime: every value due is read. */
    const readAll = async (logging: LoggingModule) : Promise<void> => {
        logging.tick();
        await settle();
    };

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-logging-'));
        dashboards = createDashboardStore(dir);
        db = new TimeSeriesDB(':memory:');
        drivers = new FakeDrivers();
        logged = [];
        module = undefined;
        clock = T0;
    });

    afterEach(async () => {
        await module?.close?.();
        await rm(dir, { recursive: true, force: true });
    });

    it('follows the dashboard\'s connection: a renewed token reaches the logger, a delete keeps what it has (hub-usability.md HB-19, HB-22)', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));

        const logging = await start();
        const id = (await dashboards.read('main'))?.id;
        const renewed = { ...HUBITAT, config: { ...HUBITAT.config, token: 'renewed-token' } };
        const before = (await dashboards.read('main'))?.version ?? '';
        const saved = await dashboards.save('main', dashboardText({ Hubitat: renewed }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]), { version: before });

        await logging.dashboardChanged({ kind: 'saved', name: 'main', version: saved.ok ? saved.version : '', id });
        await settle();

        expect(drivers.started.at(-1)?.connection).toMatchObject({ config: { token: 'renewed-token' }, follows: { dashboard: id, connection: 'Hubitat' } });

        await logging.dashboardChanged({ kind: 'renamed', from: 'main', to: 'Wall', id });
        await logging.dashboardChanged({ kind: 'deleted', name: 'Wall', id });
        await settle();

        const kept = JSON.parse(await readFile(path.join(dir, 'logging.json'), 'utf8')) as { connections: Record<string, LoggedConnection> };

        expect(kept.connections.Hubitat).toMatchObject({ from: { dashboard: 'Wall', connection: 'Hubitat' }, kept: { why: 'deleted', since: new Date(clock).toISOString() } });
        expect(kept.connections.Hubitat?.follows).toBeUndefined();
        expect(logged).toContain('logging: the connection "Hubitat" is logging\'s own now: the dashboard "Wall" was deleted');

        // Logging goes on through what it kept.
        const calls = drivers.calls.length;

        clock += 60_000;
        await readAll(logging);

        expect(drivers.calls.slice(calls)).toEqual([{ connection: 'Hubitat', sourceIds: expect.any(Array) }]);
        expect(drivers.started.at(-1)?.connection).toMatchObject({ config: { token: 'renewed-token' }, kept: { why: 'deleted' } });
    });

    it('keeps the connection as its own when the dashboard is saved without it (HB-22)', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));

        const logging = await start();
        const id = (await dashboards.read('main'))?.id;
        const before = (await dashboards.read('main'))?.version ?? '';

        await dashboards.save('main', dashboardText({}, []), { version: before });
        await logging.dashboardChanged({ kind: 'saved', name: 'main', version: 'any', id });
        await settle();

        expect(logging.status().connections).toEqual([expect.objectContaining({ id: 'Hubitat', kept: { why: 'removed', since: new Date(clock).toISOString() } })]);
        expect(logging.status().connections[0]?.following).toBeUndefined();
    });

    it('points a kept connection at another dashboard\'s connection, which it follows from then on (HB-22)', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));

        const logging = await start();
        const id = (await dashboards.read('main'))?.id;

        await dashboards.remove('main', (await dashboards.read('main'))?.version ?? '');
        await logging.dashboardChanged({ kind: 'deleted', name: 'main', id });
        await dashboards.save('Hall', dashboardText({ Hub: HUBITAT }, []), 'new');
        await settle();

        expect(await logging.apply({ kind: 'followConnection', id: 'Hubitat', dashboard: 'Hall', connection: 'Hub' })).toEqual({ ok: true });
        expect(logging.status().connections).toEqual([{ id: 'Hubitat', driver: 'hubitat', from: { dashboard: 'Hall', connection: 'Hub' }, following: true }]);
        expect(await logging.apply({ kind: 'followConnection', id: 'Hubitat', dashboard: 'Attic', connection: 'Hub' })).toEqual({ ok: false, error: 'There is no dashboard "Attic".' });
    });

    it('makes a connection taken from a dashboard on the admin page follow it (HB-19)', async () => {
        await dashboards.save('main', dashboardText({ Hubitat: HUBITAT }, []), 'new');

        const logging = await start();

        expect(await logging.apply({ kind: 'copyConnection', dashboard: 'main', connection: 'Hubitat' })).toEqual({ ok: true });
        expect(logging.status().connections).toEqual([{ id: 'Hubitat', driver: 'hubitat', from: { dashboard: 'main', connection: 'Hubitat' }, following: true }]);
    });

    it('takes in, at its start, a dashboard renamed or deleted while the hub was down (HB-19, HB-22)', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));
        // A start closes its history: each start here has a new one.
        await (await start()).close?.();
        db = new TimeSeriesDB(':memory:');

        await dashboards.rename('main', 'Wall', (await dashboards.read('main'))?.version ?? '');

        let logging = await start();

        expect(logging.status().connections[0]).toMatchObject({ from: { dashboard: 'Wall', connection: 'Hubitat' }, following: true });
        expect(logging.status().values[0]?.from).toEqual({ dashboard: 'Wall', tile: 'kitchen', source: 'primary' });

        await logging.close?.();
        db = new TimeSeriesDB(':memory:');
        await dashboards.remove('Wall', (await dashboards.read('Wall'))?.version ?? '');
        logging = await start();

        expect(logging.status().connections[0]).toMatchObject({ kept: { why: 'deleted', since: new Date(clock).toISOString() } });
        expect(logged).toContain('logging: the connection "Hubitat" is logging\'s own now: the dashboard "Wall" was deleted');
    });

    it("reads one connection's values in one call (DL-5)", async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [
            { id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } },
            { id: 'bath', label: 'Bathroom', sources: { primary: humidity } },
        ]));

        const logging = await start();

        await readAll(logging);

        // A copy from before following follows its dashboard from the start on (hub-usability.md HB-19).
        expect(drivers.started).toEqual([{ id: 'Hubitat', connection: { ...HUBITAT, from: { dashboard: 'main', connection: 'Hubitat' }, follows: { dashboard: expect.stringMatching(/^[0-9a-f]{16}$/), connection: 'Hubitat' } } }]);
        expect(drivers.calls).toEqual([{ connection: 'Hubitat', sourceIds: expect.any(Array) }]);
        expect(drivers.calls[0]?.sourceIds).toHaveLength(2);

        const status = logging.status();

        expect(status.values.map((value) => [value.name, value.status, value.last?.value])).toEqual([['Kitchen', 'ok', 21.5], ['Bathroom', 'ok', 48]]);
        expect(status.connections).toEqual([{ id: 'Hubitat', driver: 'hubitat', from: { dashboard: 'main', connection: 'Hubitat' }, following: true }]);
    });

    it('logs no value of a dashboard by itself, saved before it starts or after (issue #49)', async () => {
        await dashboards.save('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', sources: { primary: kitchen } }]), 'new');

        const logging = await start();

        await dashboards.save('phone', dashboardText({ Hubitat: HUBITAT }, [{ id: 'mode', sources: { primary: mode } }]), 'new');
        await settle();
        expect(logging.status().values).toEqual([]);
        expect(logging.status().connections).toEqual([]);
    });

    it("logs a tile's source when its editor asks, and reads it from then on (DL-27)", async () => {
        const logging = await start();
        const source = { dashboard: 'main', connectionName: 'Hubitat', ...HUBITAT, options: kitchen.params, name: 'Kitchen', tile: 'kitchen', source: 'primary' };

        expect(await logging.logSource(source)).toEqual({ ok: true, signature: signatureOf('hubitat', HUBITAT.config, kitchen.params) });
        await readAll(logging);
        expect(logging.status().values).toMatchObject([{ name: 'Kitchen', connection: 'Hubitat', last: { value: 21.5 } }]);
        expect(drivers.started.map((each) => each.id)).toEqual(['Hubitat']);

        // Asked again (another tile of the same value): nothing changes, and nothing restarts.
        expect(await logging.logSource({ ...source, name: 'Again' })).toMatchObject({ ok: true });
        expect(drivers.started).toHaveLength(1);
        expect(await logging.logSource({ ...source, driver: 'my-own-driver' })).toMatchObject({ ok: false });
    });

    it('marks a value that gives no number (DL-9)', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', sources: { primary: kitchen } }, { id: 'mode', sources: { primary: mode } }]));

        const logging = await start();

        await readAll(logging);

        // Tiles without a title: named after their options until their driver names them.
        expect(logging.status().values.map((value) => [value.name, value.status])).toEqual([['7 – temperature', 'ok'], ['7 – mode', 'not a number']]);
        expect(logged).toContain('logging: "7 – mode" gives no number; it is not logged');

        const file = JSON.parse(await readFile(path.join(dir, 'logging.json'), 'utf8')) as { values: { name: string; notNumber?: boolean }[] };

        expect(file.values.find((value) => value.name === '7 – mode')?.notNumber).toBe(true);
        expect(file.values.find((value) => value.name === '7 – temperature')?.notNumber).toBeUndefined();
    });

    it("is set up by the admin page's changes, and shows where its values are used (DL-23)", async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));

        const logging = await start();

        expect(await logging.apply({ kind: 'addValues', connection: 'Hubitat', values: [{ options: humidity.params, name: 'Bathroom humidity', unit: '%' }] })).toEqual({ ok: true });
        expect(await logging.apply({ kind: 'removeValue', signature: 'not-one' })).toEqual({ ok: false, error: 'That value is not logged.' });
        await readAll(logging);

        const overview = await logging.overview();

        expect(overview.values.map((value) => [value.name, value.last?.value, value.unit, value.usedBy])).toEqual([['Kitchen', 21.5, undefined, ['main']], ['Bathroom humidity', 48, '%', []]]);
        expect(overview.connections[0]?.config).toEqual(HUBITAT.config);
        expect(overview.dashboardConnections).toEqual([{ dashboard: 'main', connection: 'Hubitat', driver: 'hubitat', logged: 'Hubitat' }]);
        // Read with the values it had: both in one call, the driver started twice (at start, and for the new value).
        expect(drivers.started).toHaveLength(2);
        expect(drivers.calls.at(-1)?.sourceIds).toHaveLength(2);
    });

    it('shows the other values as they were after a change starts the drivers again, not as waiting', async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }, { id: 'bath', label: 'Bathroom', sources: { primary: humidity } }]));

        const logging = await start();

        await readAll(logging);

        const bathroom = logging.status().values.find((value) => value.name === 'Bathroom')!;

        await logging.apply({ kind: 'changeValue', signature: bathroom.signature, off: true });
        expect(drivers.started).toHaveLength(2);
        expect(logging.status().values.map((value) => [value.name, value.status, value.last?.value])).toEqual([['Kitchen', 'ok', 21.5], ['Bathroom', 'off', undefined]]);
    });

    it("answers a value's history, ending with its latest reading when that is newer than the last kept (DL-21)", async () => {
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', label: 'Kitchen', sources: { primary: kitchen } }]));

        const logging = await start();

        await readAll(logging);

        const signature = logging.status().values[0]!.signature;
        const route = logging.routes?.find((each) => each.path === '/api/hub/history')!;
        const ask = async (query: string) : Promise<{ status: number; body: unknown }> => {
            const answer = { status: 0, body: undefined as unknown };
            const reply = {
                code(status: number) {
                    answer.status = status;

                    return reply;
                },
                headers: () => reply,
                send(text: string) {
                    answer.body = JSON.parse(text);
                },
            };

            await route.handle({ url: new URL(`http://hub/api/hub/history?${query}`), reply } as never);

            return answer;
        };

        // Kept once, then read again a minute later unchanged (not kept): the answer ends with that reading.
        clock = T0 + 60_000;
        await readAll(logging);
        expect(await ask(`value=${signature}&period=1h`)).toEqual({ status: 200, body: { name: 'Kitchen', readings: [{ value: 21.5, time: T0 }, { value: 21.5, time: T0 + 60_000 }] } });
        expect(await ask(`value=${signature}&period=1h&grouping=5m`)).toEqual({ status: 200, body: { name: 'Kitchen', readings: [] } });
        expect(await ask('value=unknown&period=1h')).toEqual({ status: 404, body: { error: 'This value is not logged on the hub.' } });
    });

    it('logs what a device pushes, from the home network and with its secret only (DL-13 to DL-16)', async () => {
        const stations = new Map<string, AmbientWeatherDriver>();
        const stationOf = async (id: string) : Promise<AmbientWeatherDriver> => {
            const known = stations.get(id);

            if (known) {
                return known;
            }

            const driver = new AmbientWeatherDriver();

            await driver.init({}, createTestHost().host);
            stations.set(id, driver);

            return driver;
        };
        const logging = createLoggingModule({
            store: createLoggingStore(dir),
            dashboards,
            history: createHistory(db, { now: () => clock }),
            startDriver: drivers.start,
            log: (message) => logged.push(message),
            now: () => clock,
            tickMs: 0,
            timers: false,
            receive: async (id, _connection, request) => (await stationOf(id)).receive(request),
            fieldsOf: async (id) => (await stationOf(id)).choices('attribute'),
        });

        module = logging;
        await logging.start();

        // The hub makes its secret; a second one at the same name is refused.
        expect(await logging.apply({ kind: 'keepConnection', id: 'station', driver: 'ambient-weather', config: { path: 'garden' } })).toEqual({ ok: true });
        expect(await logging.apply({ kind: 'keepConnection', id: 'other', driver: 'ambient-weather', config: { path: 'garden' } })).toEqual({ ok: false, error: 'The connection "station" takes pushes at this name already.' });

        const secret = String((await logging.overview()).connections.find((each) => each.id === 'station')?.config.secret);

        expect(secret).toMatch(/^[0-9a-f]{32}$/);
        const push = async (url: string, isHomeNetwork = true, sent: { method?: 'POST' | 'PUT'; contentType?: string; body?: string } = {}) : Promise<{ status: number; body: unknown }> => {
            const route = logging.routes?.find((each) => each.path === '/push/' && each.method === (sent.method ?? 'GET'))!;
            const answer = { status: 0, body: undefined as unknown };
            const reply = {
                code(status: number) {
                    answer.status = status;

                    return reply;
                },
                headers: () => reply,
                send(text: string) {
                    answer.body = JSON.parse(text);
                },
            };

            const request = { url, method: sent.method ?? 'GET', headers: sent.contentType ? { 'content-type': sent.contentType } : {}, ...(sent.body !== undefined ? { body: sent.body } : {}) };

            await route.handle({ request, reply, isHomeNetwork, remoteAddress: '192.168.1.40' } as never);

            return answer;
        };

        expect(await push(`/push/garden/${secret}?&PASSKEY=made-up&tempf=68.0&humidity=60&stationtype=AMBWeatherV4.2.9`)).toEqual({ status: 200, body: { ok: true } });
        await settle();

        const values = logging.status().values;

        // As a weather station's are listed, each metric value before its US one.
        expect(values.map((value) => [value.name, value.status, value.last?.value])).toEqual([
            ['Outdoor temperature', 'ok', 20],
            ['Outdoor temperature (°F)', 'ok', 68],
            ['Outdoor humidity', 'ok', 60],
            ['Dew point', 'ok', 12],
            ['Dew point (°F)', 'ok', 53.6],
        ]);
        expect(drivers.started).toEqual([]);

        const overview = await logging.overview();

        expect(overview.connections.find((each) => each.id === 'station')?.push?.last?.fields).toEqual({ tempf: '68.0', humidity: '60', stationtype: 'AMBWeatherV4.2.9' });

        // Refused, and counted: a wrong secret, from outside the home network; nobody by that name.
        expect((await push(`/push/garden/wrong?tempf=99`)).status).toBe(403);
        expect((await push(`/push/garden/${secret}?tempf=99`, false)).status).toBe(403);
        expect((await push(`/push/station/${secret}?tempf=99`)).status).toBe(404);
        expect((await logging.overview()).connections.find((each) => each.id === 'station')?.push?.refused).toEqual({ count: 2, last: { at: T0, reason: 'not from the home network' } });
        expect(logging.status().values[1]?.last?.value).toBe(68);

        // A value turned off is neither kept nor added again; a later push goes on, its transform applied.
        const celsius = values[0]!.signature;
        const fahrenheit = values[1]!.signature;

        await logging.apply({ kind: 'changeValue', signature: fahrenheit, off: true });
        await logging.apply({ kind: 'changeValue', signature: celsius, transform: 'value * 10' });
        clock = T0 + 60_000;
        expect((await push(`/push/garden/${secret}?tempf=50&humidity=60`)).status).toBe(200);
        await settle();
        expect(logging.status().values.map((value) => [value.name, value.status, value.last?.value])).toEqual([
            ['Outdoor temperature', 'ok', 100],
            ['Outdoor temperature (°F)', 'off', undefined],
            ['Outdoor humidity', 'ok', 60],
            ['Dew point', 'ok', 2.6],
            ['Dew point (°F)', 'ok', 36.7],
        ]);

        // Not pushed for a quarter of an hour: late.
        clock = T0 + 17 * 60_000;
        expect(logging.status().values[2]?.status).toBe('stale');

        // A POST or a PUT, its readings in the body (the owner: GET, POST and PUT).
        expect((await push(`/push/garden/${secret}`, true, { method: 'PUT', contentType: 'application/x-www-form-urlencoded', body: 'tempf=50&humidity=70' })).status).toBe(200);
        expect((await push(`/push/garden/${secret}`, true, { method: 'POST', contentType: 'application/json', body: '{"tempf":50,"humidity":80}' })).status).toBe(200);
        await settle();
        expect(logging.status().values[2]).toMatchObject({ status: 'ok', last: { value: 80 } });

        // Removed and added again: nothing came yet.
        expect(await logging.apply({ kind: 'removeConnection', id: 'station' })).toEqual({ ok: true });
        expect(await logging.apply({ kind: 'keepConnection', id: 'station', driver: 'ambient-weather', config: { path: 'garden' } })).toEqual({ ok: true });
        expect((await logging.overview()).connections.find((each) => each.id === 'station')?.push).toBeUndefined();
    });

    it("names a tile's value without a title from its driver, those named after a tile's id before too, never the admin's (DL-3)", async () => {
        const store = createLoggingStore(dir);

        await store.write({
            ...structuredClone(DEFAULT_LOGGING),
            connections: { Hubitat: HUBITAT },
            // Named after its tile's id, as before 2026-11-14.
            values: [{ signature: signatureOf('hubitat', HUBITAT.config, humidity.params)!, connection: 'Hubitat', options: humidity.params, name: 't3f9', from: { dashboard: 'old', tile: 't3f9', source: 'primary' } }],
        });
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 't1a2', sources: { primary: kitchen } }, { id: 't5b6', label: 'Mode', sources: { primary: mode } }]));

        const asked: string[] = [];
        const logging = createLoggingModule({
            store,
            dashboards,
            history: createHistory(db, { now: () => clock }),
            startDriver: drivers.start,
            log: (message) => logged.push(message),
            now: () => clock,
            tickMs: 0,
            timers: false,
            nameOf: async (_connection, _driver, options) => {
                asked.push(String(options.attribute));

                return `Sensor ${String(options.tagValue)} – ${String(options.attribute)}`;
            },
        });

        module = logging;
        await logging.start();
        await logging.nameValues();

        expect(logging.status().values.map((value) => value.name)).toEqual(['Sensor 8 – humidity', 'Sensor 7 – temperature', 'Mode']);
        expect(asked.sort()).toEqual(['humidity', 'temperature']);

        // A name the admin gives stays.
        const kitchenValue = logging.status().values[1]!;

        await logging.apply({ kind: 'changeValue', signature: kitchenValue.signature, name: 'Kitchen' });
        await logging.nameValues();
        expect(logging.status().values.map((value) => value.name)).toEqual(['Sensor 8 – humidity', 'Kitchen', 'Mode']);
    });

    it('keeps what it reads in the history, written when it closes (DL-18)', async () => {
        const file = path.join(dir, 'history.db');

        db = new TimeSeriesDB(file);
        await saveLogged('main', dashboardText({ Hubitat: HUBITAT }, [{ id: 'kitchen', sources: { primary: kitchen } }]));

        const logging = await start();

        await readAll(logging);
        await logging.close?.();

        const kept = new TimeSeriesDB(file);

        expect(kept.latest({}).map((point) => [point.ts, point.value])).toEqual([[T0, 21.5]]);
        kept.close();
    });
});

describe('numberOf (DL-9)', () => {
    it('gives the number of a single reading, a number in text, or on and off as 1 and 0', () => {
        expect(numberOf([{ value: 21.5 }])).toBe(21.5);
        expect(numberOf([{ value: '48' }])).toBe(48);
        expect(numberOf([{ value: true }])).toBe(1);
        expect(numberOf([{ value: 'off' }])).toBe(0);
        expect(numberOf([{ value: 'On' }])).toBe(1);
    });

    it('gives none for text, records, nothing, or a list of readings (a history)', () => {
        expect(numberOf([{ value: 'heat' }])).toBeNull();
        expect(numberOf([{ value: { a: 1 } }])).toBeNull();
        expect(numberOf([{ value: Number.NaN }])).toBeNull();
        expect(numberOf(null)).toBeNull();
        expect(numberOf([{ value: 1, time: 1 }, { value: 2, time: 2 }])).toBeNull();
    });
});

describe('the logging store with credentials kept apart (secrets SE-6)', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'casa-logging-secrets-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('keeps placeholders in logging.json and gives the credentials back on reading', async () => {
        const secrets = createSecretStore(dir, Buffer.alloc(32, 7));
        const store = createLoggingStore(dir, { store: secrets, secretKeysOf: (driver) => (driver === 'hubitat' ? ['token'] : driver === 'ambient-weather' ? ['secret'] : []) });

        const influx = { id: 'home', version: 2 as const, url: 'http://10.0.0.9:8086', org: 'casa', bucket: 'tilez', token: 'made-up-influx-token' };

        const station = { driver: 'ambient-weather', config: { path: 'station', secret: 'made-up-push-secret' } };

        await store.write({ ...(await store.read()), connections: { Hubitat: HUBITAT, station }, influx: [influx] });

        const file = await readFile(path.join(dir, 'logging.json'), 'utf8');

        expect(file).not.toContain('made-up-token');
        expect(file).not.toContain('made-up-influx-token');
        expect(file).not.toContain('made-up-push-secret');
        expect(file).toContain('10.0.0.20');
        expect(Object.values(await secrets.read(LOGGING_SECRETS)).sort()).toEqual(['made-up-influx-token', 'made-up-push-secret', 'made-up-token']);
        expect((await store.read()).connections.Hubitat).toEqual(HUBITAT);
        expect((await store.read()).connections.station).toEqual(station);
        expect((await store.read()).influx).toEqual([influx]);
    });
});

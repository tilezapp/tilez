import { describe, expect, it } from 'vitest';
import { signatureOf } from '@tilez/drivers/signature';
import { parseDashboardSource, withSource, withValuesNow, type DashboardSource } from '../../src/logging/dashboard_values.ts';
import { DEFAULT_LOGGING, type LoggingConfig } from '../../src/logging/logging_store.ts';
import { ANNA, HUBITAT } from './support.ts';

const empty = () : LoggingConfig => structuredClone(DEFAULT_LOGGING);
const kitchen = { tagValue: '7', attribute: 'temperature' };
const humidity = { tagValue: '7', attribute: 'humidity' };

const sourceOf = (options: Record<string, unknown>, more: Partial<DashboardSource> = {}) : DashboardSource => ({
    dashboard: 'main',
    connectionName: 'Hubitat',
    ...HUBITAT,
    options,
    ...more,
});

/** The configuration a source leaves, failing the test where it is refused. */
function logged(config: LoggingConfig, source: DashboardSource) : LoggingConfig {
    const result = withSource(config, source);

    if (!result.ok) {
        throw new Error(result.error);
    }

    return result.config;
}

describe("a tile's source, logged when its editor asks (data-logging DL-27, issue #49)", () => {
    it('copies its connection in, and names the value after the tile', () => {
        const result = withSource(empty(), sourceOf(kitchen, { name: 'Kitchen', tile: 't1', source: 'primary' }));

        expect(result).toMatchObject({ ok: true, signature: signatureOf('hubitat', HUBITAT.config, kitchen) });
        expect(result.ok && result.config.connections).toEqual({ Hubitat: { ...HUBITAT, from: { dashboard: 'main', connection: 'Hubitat' } } });
        expect(result.ok && result.config.values).toEqual([
            { signature: signatureOf('hubitat', HUBITAT.config, kitchen), connection: 'Hubitat', options: kitchen, name: 'Kitchen', from: { dashboard: 'main', tile: 't1', source: 'primary' } },
        ]);
    });

    it('makes the connection it takes in follow its dashboard, by the dashboard\'s id, which the value keeps too (hub-usability.md HB-19, HB-5)', () => {
        const result = withSource(empty(), sourceOf(kitchen, { name: 'Kitchen', tile: 'kitchen' }), 'a1b2c3d4e5f60718');

        expect(result.ok && result.config.connections.Hubitat).toEqual({ ...HUBITAT, from: { dashboard: 'main', connection: 'Hubitat' }, follows: { dashboard: 'a1b2c3d4e5f60718', connection: 'Hubitat' } });
        expect(result.ok && result.config.values[0]?.from).toEqual({ dashboard: 'main', dashboardId: 'a1b2c3d4e5f60718', tile: 'kitchen', source: 'primary' });
    });

    it('logs a value now, also from a tile that shows its past (demo-driver DM-18)', () => {
        const demo = { driver: 'demo', config: {} };
        const outside = { device: 'weather-station', value: 'temperature' };
        const result = withSource(empty(), { dashboard: 'Kitchen', connectionName: 'demo', ...demo, options: { ...outside, history: '24h' }, name: 'Outside' });

        expect(result).toMatchObject({ ok: true, signature: signatureOf('demo', {}, outside) });
        expect(result.ok && result.config.values[0]?.options).toEqual(outside);
    });

    it('lets values logged with their history before read their value now, again, and leaves out one logged twice so', () => {
        const demo = { driver: 'demo', config: {} };
        const outside = { device: 'weather-station', value: 'temperature' };
        const gust = { device: 'weather-station', value: 'highestGustToday' };
        const before: LoggingConfig = {
            ...empty(),
            connections: { demo },
            values: [
                { signature: 'old-outside', connection: 'demo', options: { ...outside, history: '24h' }, name: 'Outside', notNumber: true },
                { signature: signatureOf('demo', {}, gust)!, connection: 'demo', options: gust, name: 'Gust' },
                { signature: 'old-gust', connection: 'demo', options: { ...gust, history: '1h' }, name: 'Gust again', notNumber: true },
            ],
        };
        const after = withValuesNow(before);

        expect(after.values).toEqual([
            { signature: signatureOf('demo', {}, outside), connection: 'demo', options: outside, name: 'Outside' },
            before.values[1],
        ]);
        expect(withValuesNow(after)).toBe(after);
    });

    it('lets the hub name a value without a title, from its options until its driver answers', () => {
        expect(logged(empty(), sourceOf(kitchen, { name: ' ' })).values[0]).toMatchObject({ name: '7 – temperature', autoName: true });
    });

    it("joins the logger's connection that reads the same system, not a second one (QDL-11)", () => {
        const first = logged(empty(), sourceOf(kitchen));
        // Another dashboard calls the same hub by another name, with another token.
        const next = logged(first, sourceOf(humidity, { dashboard: 'main-phone', connectionName: 'My-hub', config: { ...HUBITAT.config, token: 'another' } }));

        expect(Object.keys(next.connections)).toEqual(['Hubitat']);
        expect(next.values.map((value) => value.connection)).toEqual(['Hubitat', 'Hubitat']);
    });

    it('copies a connection to another system under a free name', () => {
        const first = logged(empty(), sourceOf(kitchen));
        const next = logged(logged(first, sourceOf(kitchen, { config: { ...HUBITAT.config, host: '10.0.0.21' } })), sourceOf({ attribute: 'temperature' }, { connectionName: 'Anna', ...ANNA }));

        expect(Object.keys(next.connections)).toEqual(['Hubitat', 'Hubitat-2', 'Anna']);
        expect(next.connections['Hubitat-2']?.config.host).toBe('10.0.0.21');
    });

    it('leaves a value logged already as it is, and reads one turned off again', () => {
        const first = logged(empty(), sourceOf(kitchen, { name: 'Kitchen' }));
        const again = withSource(first, sourceOf(kitchen, { name: 'Another title' }));
        const turnedOff = { ...first, values: first.values.map((value) => ({ ...value, off: true as const })) };

        expect(again).toMatchObject({ ok: true, config: first });
        expect(logged(turnedOff, sourceOf(kitchen)).values).toEqual(first.values);
    });

    it("takes a cloud driver's value too: its user asked for it", () => {
        const weather = { driver: 'casa-weather', config: {} };

        expect(Object.keys(logged(empty(), sourceOf({ lat: 51, lon: 3.7, read: 'current', value: 'temperature' }, { connectionName: 'Weather', ...weather })).connections)).toEqual(['Weather']);
    });

    it('refuses a driver that is not built in', () => {
        expect(withSource(empty(), sourceOf({ value: 'x' }, { driver: 'my-own-driver', config: {} }))).toEqual({ ok: false, error: '"my-own-driver" is not a built-in driver: it cannot be logged on the hub yet.' });
    });
});

describe("a request's source (POST /api/hub/logging/source)", () => {
    it('takes the dashboard, its connection and the options, and the tile when given', () => {
        expect(parseDashboardSource({ dashboard: 'main', connection: { name: 'Hubitat', ...HUBITAT }, options: kitchen, name: 'Kitchen', tile: 't1', source: 'primary' })).toEqual(
            sourceOf(kitchen, { name: 'Kitchen', tile: 't1', source: 'primary' }),
        );
    });

    it('says what is missing or wrong', () => {
        expect(parseDashboardSource(undefined)).toBeTypeOf('string');
        expect(parseDashboardSource({ dashboard: 'main', connection: { name: 'Hubitat', driver: 'hubitat' }, options: kitchen })).toBeTypeOf('string');
        expect(parseDashboardSource({ dashboard: 'main', connection: { name: 'Hubitat', ...HUBITAT }, options: kitchen, name: 7 })).toBe('"name" must be a text.');
    });
});

import { describe, expect, it } from 'vitest';
import { signatureOf } from '@tilez/drivers/signature';
import type { Dashboard, ScreenTile, SlotNeeds } from '@tilez/model';
import { hubHistoryReads, loggedName, sourceSignature, takesLogging } from '../../src/editing/hub_logging.tsx';

const HUBITAT = { driver: 'hubitat', config: { host: '10.0.0.20', appId: 12, token: 'made-up-token' } };
const dashboard = { connections: { Hubitat: HUBITAT, Mine: { driver: 'my-own-driver', config: {} } } } as unknown as Dashboard;
const kitchen = { connection: 'Hubitat', params: { tagValue: '7', attribute: 'temperature' } };
const layout = { x: 1, y: 1, width: 2, height: 2 };

const valueTile = (more: Record<string, unknown> = {}) : ScreenTile => ({ id: 't1', type: 'value', layout, options: {}, dataSources: { primary: kitchen }, ...more }) as unknown as ScreenTile;

describe('a source that may be logged on the hub (data-logging DL-26, QDL-17)', () => {
    const reading: SlotNeeds = { gives: ['number', 'onOff', 'level', 'text'], label: 'Reading' };

    it('takes a number, a level, or on and off', () => {
        expect(takesLogging(reading, { kind: 'number', unit: '°C' })).toBe(true);
        expect(takesLogging(reading, { kind: 'onOff' })).toBe(true);
        expect(takesLogging({ gives: ['onOff'], commands: true, label: 'Data source' }, { kind: 'onOff' })).toBe(true);
    });

    it("leaves out a text, and a thermostat's or a light's slot", () => {
        expect(takesLogging(reading, { kind: 'text' })).toBe(false);
        expect(takesLogging({ gives: ['thermostat'], commands: true, label: 'Thermostat' }, undefined)).toBe(false);
        expect(takesLogging({ gives: ['light'], commands: true, label: 'Light' }, { kind: 'number' })).toBe(false);
    });

    it('lets the slot decide where the driver does not say what a source gives', () => {
        expect(takesLogging(reading, undefined)).toBe(true);
    });
});

describe("a tile's source as the hub knows it", () => {
    it('has the signature the hub logs it by; none for a driver that is not built in', () => {
        expect(sourceSignature(dashboard, kitchen)).toBe(signatureOf('hubitat', HUBITAT.config, kitchen.params));
        expect(sourceSignature(dashboard, { connection: 'Mine', params: { value: 'x' } })).toBeUndefined();
        expect(sourceSignature(dashboard, { connection: 'Gone', params: {} })).toBeUndefined();
        expect(sourceSignature(dashboard, undefined)).toBeUndefined();
    });

    it("is named after the tile's title, with the source's name where the tile has several", () => {
        expect(loggedName(valueTile({ label: 'Kitchen' }), 'primary')).toBe('Kitchen');
        expect(loggedName(valueTile({ label: 'Kitchen', dataSources: { primary: kitchen, humidity: kitchen } }), 'humidity')).toBe('Kitchen – humidity');
        expect(loggedName(valueTile(), 'primary')).toBeUndefined();
        // A new tile's title is its type's until the user or the source names it: the hub names it then.
        expect(loggedName(valueTile({ label: 'Value' }), 'primary')).toBeUndefined();
    });

    it("is what a value tile's sparkline from the hub reads (DL-28)", () => {
        expect(hubHistoryReads(dashboard, valueTile({ options: { sparkline: { fromHub: true } } }))).toEqual([{ signature: signatureOf('hubitat', HUBITAT.config, kitchen.params), what: 'sparkline' }]);
        expect(hubHistoryReads(dashboard, valueTile({ options: { sparkline: {} } }))).toEqual([]);
    });

    it("is what a graph's series from the hub read, each value once (DL-29)", () => {
        const humidity = { connection: 'Hubitat', params: { tagValue: '7', attribute: 'humidity' } };
        const graphOf = (series: Record<string, unknown>[]) : ScreenTile => ({ id: 'g1', type: 'graph', layout, options: { graph: { series } }, dataSources: { primary: kitchen, humidity } }) as unknown as ScreenTile;
        const signature = (source: typeof kitchen) : string => signatureOf('hubitat', HUBITAT.config, source.params) ?? '';

        expect(hubHistoryReads(dashboard, graphOf([{ source: 'primary', fromHub: true }]))).toEqual([{ signature: signature(kitchen), what: 'graph' }]);
        expect(hubHistoryReads(dashboard, graphOf([
            { source: 'primary', fromHub: true, label: 'Kitchen' },
            { source: 'humidity', fromHub: true },
            { source: 'primary', fromHub: true },
            { source: 'humidity' },
        ]))).toEqual([{ signature: signature(kitchen), what: 'series “Kitchen”' }, { signature: signature(humidity), what: 'series 2' }]);
        expect(hubHistoryReads(dashboard, graphOf([{ source: 'primary' }]))).toEqual([]);
    });
});

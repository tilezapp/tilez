import { describe, expect, it } from 'vitest';
import type { DataSource } from '@tilez/driver-sdk';
import { createTestHost, type HttpAnswers } from '@tilez/driver-sdk/testing';
import { checkDriverConfig } from '../src/config.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import { historyUrl, TilezHubDriver } from '../src/tilez_hub.ts';

// The Tilez Hub history driver (docs/specs/data-logging.md DL-22), against a stand-in for the hub's
// history routes, through the permission gate of its manifest.

const HUB = 'https://hub.tilez.invalid/api/hub/history';
const VALUES = { values: [{ signature: 'abc', name: 'Living room', unit: '°C', connection: 'Hubitat', last: { value: 21.5, at: 1 } }, { signature: 'def', name: 'Grid', connection: 'demo' }] };
const HISTORY = { name: 'Living room', unit: '°C', readings: [{ value: 21, time: 1000 }, { value: 21.5, time: 2000 }] };

async function started(http: HttpAnswers = { [`${HUB}/values`]: { body: JSON.stringify(VALUES) }, [`${HUB}?`]: { body: JSON.stringify(HISTORY) } }) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS['tilez-hub'], config: {}, http });
    const driver = new TilezHubDriver();

    await driver.init({}, test.host);

    return { driver, test };
}

const source = (options: Record<string, unknown>) : DataSource => ({ id: 's', ...options });

describe('the Tilez Hub history driver', () => {
    it('asks the hub for a value, with its period, grouping and function', () => {
        expect(historyUrl({ value: 'abc' })).toBe(`${HUB}?value=abc`);
        expect(historyUrl({ value: 'abc', period: '24h', grouping: '15m', func: 'max' })).toBe(`${HUB}?value=abc&period=24h&grouping=15m&func=max`);
        expect(historyUrl({})).toBeUndefined();
    });

    it('reads a history, and lists the logged values as choices', async () => {
        const { driver, test } = await started();
        const history = source({ value: 'abc', period: '24h' });

        await driver.refresh([history]);

        expect(test.denied).toEqual([]);
        expect(test.notified).toEqual(['s']);
        expect(await driver.read(history)).toEqual([{ value: 21, time: 1000 }, { value: 21.5, time: 2000 }]);
        expect(await driver.choices('value')).toEqual([
            { value: 'abc', label: 'Living room', detail: '21.5 °C · on Hubitat', gives: { kind: 'number', unit: '°C' } },
            { value: 'def', label: 'Grid', detail: 'on demo', gives: { kind: 'number' } },
        ]);
        expect(await driver.describeSource(history)).toEqual({ gives: { kind: 'history', unit: '°C' }, commands: [] });
    });

    it("says why the hub refused, and what a test finds", async () => {
        const { driver, test } = await started({ [`${HUB}/values`]: { body: JSON.stringify(VALUES) }, [`${HUB}?`]: { status: 404, body: JSON.stringify({ error: 'This value is not logged on the hub.' }) } });

        await driver.refresh([source({ value: 'gone' })]);

        expect(test.failures).toEqual([{ sourceId: 's', reason: 'This value is not logged on the hub.' }]);
        expect(await driver.test()).toEqual({ ok: true, detail: 'The Tilez Hub logs 2 values.' });
    });

    it('needs no settings, and reaches only its placeholder host', () => {
        expect(checkDriverConfig('tilez-hub', {})).toEqual([]);
        expect(BUILT_IN_MANIFESTS['tilez-hub'].permissions.hosts).toEqual(['hub.tilez.invalid']);
    });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest, type DriverManifest } from '@tilez/driver-sdk';
import { createTestHost, runDriver } from '@tilez/driver-sdk/testing';
import createDriver from '../src/driver.ts';

// The manifest is read as the app reads it, so these tests also check it, and every request
// goes through the permission gate with it.
function loadManifest() : DriverManifest {
    const result = parseManifest(JSON.parse(readFileSync(new URL('../driver.json', import.meta.url), 'utf8')));
    if (!result.ok) {
        throw new Error(`driver.json: ${result.issues.join('; ')}`);
    }

    return result.manifest;
}

describe('json-http driver', () => {
    const manifest = loadManifest();
    const config = { url: 'http://meter.local/api/v1/data', token: 'abc' };

    it('reports the JSON answer, and a source picks a field with attribute', async () => {
        const test = createTestHost({ manifest, config, http: { 'http://meter.local/': { body: '{"active_power_w": 512, "unit": "W"}' } } });
        const power = { id: 'power', attribute: 'active_power_w' };
        const all = { id: 'all' };

        const readings = await runDriver(createDriver(), test.host, { config, sources: [power, all] });

        expect(readings.get('power')).toEqual([{ value: 512 }]);
        expect(readings.get('all')).toEqual([{ value: { active_power_w: 512, unit: 'W' } }]);
        expect(test.requests[0]?.init.headers).toEqual({ Authorization: 'Bearer abc' });
    });

    it('fails the due sources when the URL answers an error', async () => {
        const test = createTestHost({ manifest, config, http: { 'http://meter.local/': { status: 503, body: '' } } });

        await runDriver(createDriver(), test.host, { config, sources: [{ id: 'power' }] });

        expect(test.failures).toEqual([{ sourceId: 'power', reason: 'the URL answered 503' }]);
    });

    it('offers the answer\'s fields as choices, says what one gives, and tests the URL', async () => {
        const test = createTestHost({ manifest, config, http: { 'http://meter.local/': { body: '{"active_power_w": 512, "unit": "W"}' } } });
        const driver = createDriver();
        await driver.init(config, test.host);

        expect(await driver.choices?.('attribute', {})).toEqual([
            { value: 'active_power_w', label: 'active_power_w', detail: '512', gives: { kind: 'number' } },
            { value: 'unit', label: 'unit', detail: 'W', gives: { kind: 'text' } },
        ]);
        expect(await driver.describeSource?.({ attribute: 'active_power_w' })).toEqual({ gives: { kind: 'number' }, commands: [] });
        expect(await driver.test?.()).toEqual({ ok: true, detail: 'Read one reading.' });
    });

    it('may reach only the host in its url setting', async () => {
        // The gate is given the configured host; a driver that went elsewhere would be refused.
        const test = createTestHost({ manifest, config, http: { 'http://': { body: '{}' } } });

        await runDriver(createDriver(), test.host, { config: { url: 'http://other.local/data' }, sources: [{ id: 'power' }] });

        expect(test.requests).toEqual([]);
        expect(test.denied).toEqual([expect.stringContaining('not permitted: other.local')]);
    });
});

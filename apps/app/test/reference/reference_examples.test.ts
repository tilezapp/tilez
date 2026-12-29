import { describe, expect, it } from 'vitest';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { DemoDriver } from '@tilez/drivers';
import { DRIVER_CONFIG_SCHEMAS, DRIVER_SOURCE_SCHEMAS, checkDriverConfig, type BuiltInDriverName } from '@tilez/drivers/config';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { parseDashboard } from '@tilez/model';
import { TILE_CATALOG } from '../../src/editing/tile_catalog.ts';
import { CONNECTION_EXAMPLES, DEMO_CONNECTION, DEMO_CONNECTION_NAME, TILE_EXAMPLES, connectionDashboard, type DashboardDriverName } from '../../src/reference/reference_examples.ts';

type Json = Record<string, unknown>;

const parse = (dashboard: unknown) => parseDashboard(JSON.stringify(dashboard));

/** Fails on a field the parser does not know, which it would drop without a word: the parsed tile keeps every option the example gives. */
function expectParsed(dashboard: Json, label: string) : void {
    const result = parse(dashboard);

    expect(result.ok ? 'ok' : JSON.stringify(result.issues), label).toBe('ok');

    if (!result.ok) {
        return;
    }

    const given = ((dashboard.screens as Json[])[0]?.tiles as Json[])[0] as Json;
    const parsed = result.dashboard.screens[0]?.tiles[0] as unknown as Json;
    const { dataSource: _short, dataSources: _named, ...rest } = given;

    expect(parsed, label).toMatchObject(rest);
}

/** The data sources of a tile example: its short one, and those by name. */
function dataSourcesOf(tile: Json) : Json[] {
    return [...(tile.dataSource ? [tile.dataSource as Json] : []), ...Object.values((tile.dataSources ?? {}) as Record<string, Json>)];
}

describe('the examples of the dashboard reference', () => {
    it('has a tile of every type, each in a dashboard with the demo connection', () => {
        const types = TILE_CATALOG.map((entry) => entry.type).filter((type) => type !== 'group');

        expect(Object.keys(TILE_EXAMPLES).sort()).toEqual([...types].sort());

        for (const [type, tile] of Object.entries(TILE_EXAMPLES)) {
            expect(tile.type, type).toBe(type);
            expectParsed({ schemaVersion: 4, connections: { [DEMO_CONNECTION_NAME]: DEMO_CONNECTION }, screens: [{ name: 'Home', tiles: [tile] }] }, type);
        }
    });

    it('reads only devices and values the demo home has, and sends only its commands', async () => {
        const test = createTestHost({ manifest: BUILT_IN_MANIFESTS.demo, config: {}, instantSleep: true });
        const driver = new DemoDriver();
        await driver.init({}, test.host);

        const devices = new Set((await driver.choices('device', {})).map((choice) => choice.value));

        for (const [type, tile] of Object.entries(TILE_EXAMPLES)) {
            for (const source of dataSourcesOf(tile)) {
                const params = source.params as Json;

                expect(source.connection, type).toBe(DEMO_CONNECTION_NAME);
                expect(DRIVER_SOURCE_SCHEMAS.demo.safeParse(params).success, `${type}: ${JSON.stringify(params)}`).toBe(true);
                expect(devices.has(String(params.device)), `${type}: ${String(params.device)}`).toBe(true);

                if (params.value !== undefined) {
                    const values = (await driver.choices('value', { device: params.device })).map((choice) => choice.value);
                    expect(values, `${type}: ${String(params.device)}`).toContain(params.value);
                }

                const command = (tile.options as Json | undefined)?.command;

                if (typeof command === 'string') {
                    const commands = (await driver.describeSource(params)).commands?.map((info) => info.name) ?? [];
                    expect(commands, `${type}: ${String(params.device)}`).toContain(command);
                }
            }
        }
    });

    it('has a connection of every driver a dashboard can have that its driver takes, with a data source it takes, in a dashboard', () => {
        // Not of those that receive pushes: they run only on a Tilez Hub (data-logging DL-13).
        expect(Object.keys(CONNECTION_EXAMPLES).sort()).toEqual(Object.keys(DRIVER_CONFIG_SCHEMAS).filter((driver) => BUILT_IN_MANIFESTS[driver as BuiltInDriverName].receives !== true).sort());

        for (const driver of Object.keys(CONNECTION_EXAMPLES) as DashboardDriverName[]) {
            const example = CONNECTION_EXAMPLES[driver];

            expect(checkDriverConfig(driver, example.config), driver).toEqual([]);
            expect(DRIVER_SOURCE_SCHEMAS[driver].safeParse(example.params).success, driver).toBe(true);
            expectParsed(connectionDashboard(driver), driver);
        }
    });
});

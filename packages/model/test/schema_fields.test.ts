import { describe, expect, it } from 'vitest';
import { tileOptionsJsonSchema } from '../src/index.ts';

// `essential`: the essentials of each tile type, which the editor shows before More options (editor-usability.md EU-2, EU-3).

type Json = Record<string, unknown>;

/** The names of the properties marked essential in an object schema. */
function essentials(schema: unknown) : string[] {
    const properties = (schema as { properties?: Record<string, Json> }).properties ?? {};

    return Object.entries(properties).filter(([, property]) => property['x-essential'] === true).map(([name]) => name);
}

describe('the essentials of each tile type (EU-3)', () => {
    it('are marked in the types\' schemas, and a type not marked yet has none', () => {
        // A value tile's Decimals is the editor's own, over its number format.
        expect(essentials(tileOptionsJsonSchema('value'))).toEqual(['unit']);
        expect(essentials(tileOptionsJsonSchema('light'))).toEqual(['icon']);
        expect(essentials(tileOptionsJsonSchema('switch'))).toEqual(['onIcon', 'offIcon']);
        expect(essentials(tileOptionsJsonSchema('status'))).toEqual(['states']);
        expect(essentials(tileOptionsJsonSchema('text'))).toEqual(['text']);
        expect(essentials((tileOptionsJsonSchema('graph').properties as Record<string, Json>).graph)).toEqual(['series']);
        expect(essentials(tileOptionsJsonSchema('clock'))).toEqual([]);
    });

    it('are, for a thermostat, the thermostat itself, or its temperature and its set point', () => {
        const ways = (tileOptionsJsonSchema('thermostat').anyOf ?? []) as Json[];

        expect(ways.map(essentials)).toEqual([['source'], ['temperature', 'setpoint']]);
    });

    it('keep what the field was marked with before: a slot stays a slot', () => {
        const byDevice = ((tileOptionsJsonSchema('thermostat').anyOf ?? []) as Json[])[0] as { properties: Record<string, Json> };

        expect(byDevice.properties.source).toMatchObject({ 'x-essential': true, title: 'Thermostat', slot: { label: 'Thermostat' } });
    });
});

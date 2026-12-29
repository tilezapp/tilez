import { describe, expect, it } from 'vitest';
import { fallbackName, isNamedAfterTileId, nameFromDriver } from '../../src/logging/value_names.ts';

// A logged value's name where its tile has no title: never the tile's id (the owner, 2026-11-14).

const HUBITAT_CHOICES: Readonly<Record<string, { value: string; label: string }[]>> = {
    device: [{ value: '7', label: 'Kitchen sensor' }, { value: '8', label: 'Hall' }],
    attribute: [{ value: 'temperature', label: 'Temperature' }],
};

describe("a value's name from its driver", () => {
    it('is the labels of its listed options, in its form’s order', async () => {
        const asked: string[] = [];
        const name = await nameFromDriver('hubitat', { attribute: 'temperature', device: '7' }, async (parameter) => {
            asked.push(parameter);

            return HUBITAT_CHOICES[parameter] ?? [];
        });

        expect(name).toBe('Kitchen sensor – Temperature');
        expect(asked).toEqual(['device', 'attribute']);
    });

    it('is none while the driver does not know one of them, nor for a driver that is not built in', async () => {
        expect(await nameFromDriver('hubitat', { device: '9', attribute: 'temperature' }, async (parameter) => HUBITAT_CHOICES[parameter] ?? [])).toBeUndefined();
        expect(await nameFromDriver('my-own', { device: '7' }, async () => [])).toBeUndefined();
    });

    it('takes the driver\'s words for a typed path, or the path where the driver does not list it', async () => {
        const choices = async () => [{ value: '$.rooms[0].temperature', label: 'rooms \u203a 1 \u203a temperature' }];

        expect(await nameFromDriver('http-api', { path: '$.rooms[0].temperature' }, choices)).toBe('rooms \u203a 1 \u203a temperature');
        expect(await nameFromDriver('http-api', { path: '$.rooms[-1].temperature' }, choices)).toBe('$.rooms[-1].temperature');
    });

    it('is what was typed where a value may be typed, without asking the driver (an MQTT topic)', async () => {
        const name = await nameFromDriver('mqtt', { topic: 'meter/power', value: 'watts', staleAfter: '10m' }, async () => {
            throw new Error('asked');
        });

        expect(name).toBe('meter/power – watts');
    });

    it("is its options until then, and a name after the tile's id is known as one", () => {
        expect(fallbackName({ id: 'x', device: '7', attribute: 'temperature', refreshInterval: 10 })).toBe('7 – temperature');
        expect(fallbackName({ measurement: 'climate', field: 'temperature', where: [{ tag: 'room', value: 'kitchen' }, { tag: 'floor', op: '!=', value: '1' }] })).toBe('climate – temperature – room kitchen, floor != 1');
        expect(fallbackName({})).toBe('value');

        const from = { dashboard: 'main', tile: 't3f9', source: 'primary' };

        expect(isNamedAfterTileId({ signature: 's', connection: 'c', options: {}, name: 't3f9', from })).toBe(true);
        expect(isNamedAfterTileId({ signature: 's', connection: 'c', options: {}, name: 't3f9 – primary', from })).toBe(true);
        expect(isNamedAfterTileId({ signature: 's', connection: 'c', options: {}, name: 'Kitchen', from })).toBe(false);
    });
});

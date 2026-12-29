import { describe, expect, it } from 'vitest';
import { parsePath, pathChoices, shownValue, valueAtPath } from '../src/json_path.ts';

const ANSWER = {
    current: { temperature: 21.4, 'outside temp': '7.5', on: true },
    rooms: [
        { name: 'Kitchen', temperature: 20, sensor: { id: 4 } },
        { name: "Tom's room", temperature: 18, sensor: { id: 9 } },
    ],
    hours: [1, 2, 3],
    nothing: null,
};

function at(path: string) : unknown {
    const parsed = parsePath(path);

    if (!parsed.ok) {
        throw new Error(parsed.reason);
    }

    return valueAtPath(ANSWER, parsed.steps);
}

describe('a path (HA-11)', () => {
    it.each([
        ['$.current.temperature', 21.4],
        ['current.temperature', 21.4],
        ["$['current']['outside temp']", '7.5'],
        ['$["current"]["outside temp"]', '7.5'],
        ['$.rooms[0].temperature', 20],
        ['$.rooms[-1].temperature', 18],
        ["$.rooms[?@.name == 'Kitchen'].temperature", 20],
        ["$.rooms[?(@.name=='Kitchen')].temperature", 20],
        ["$.rooms[?@.name == 'Tom\\'s room'].temperature", 18],
        ['$.rooms[?@.sensor.id == 9].name', "Tom's room"],
        ['$.nothing', null],
    ])('%s is %j', (path, value) => {
        expect(at(path)).toBe(value);
    });

    it('is the whole answer for $', () => {
        expect(at('$')).toBe(ANSWER);
    });

    it('gives nothing for what is not there, nor for what every object has', () => {
        for (const path of ['$.current.humidity', '$.rooms[7].name', "$.rooms[?@.name == 'Attic'].temperature", '$.current.temperature.high', '$.toString', '$.hours.length']) {
            expect(at(path)).toBeUndefined();
        }
    });

    it.each(['$..temperature', '$.rooms[*].name', '$.hours[0:2]', '$.rooms[?@.temperature > 19]', '$.length(@)', '$.rooms['])('refuses %s, in words', (path) => {
        expect(parsePath(path)).toEqual({ ok: false, reason: expect.stringContaining('is not a path Tilez can read') as string });
    });
});

describe('the values listed (HA-10)', () => {
    it('names an item by its name where that tells the items apart, each path giving its value', () => {
        const choices = pathChoices(ANSWER);

        expect(choices.map(({ value, label }) => [value, label])).toEqual([
            ['$.current.temperature', 'current › temperature'],
            ["$.current['outside temp']", 'current › outside temp'],
            ['$.current.on', 'current › on'],
            ["$.rooms[?@.name == 'Kitchen'].name", 'rooms › Kitchen › name'],
            ["$.rooms[?@.name == 'Kitchen'].temperature", 'rooms › Kitchen › temperature'],
            ["$.rooms[?@.name == 'Kitchen'].sensor.id", 'rooms › Kitchen › sensor › id'],
            ["$.rooms[?@.name == 'Tom\\'s room'].name", "rooms › Tom's room › name"],
            ["$.rooms[?@.name == 'Tom\\'s room'].temperature", "rooms › Tom's room › temperature"],
            ["$.rooms[?@.name == 'Tom\\'s room'].sensor.id", "rooms › Tom's room › sensor › id"],
            ['$.hours[0]', 'hours › 1'],
            ['$.hours[1]', 'hours › 2'],
            ['$.hours[2]', 'hours › 3'],
            ['$.nothing', 'nothing'],
        ]);

        for (const { value } of choices) {
            expect(at(value)).not.toBeUndefined();
        }
    });

    it('names items by their place where two have the same name, and prefers the id', () => {
        const same = { list: [{ name: 'a', v: 1 }, { name: 'a', v: 2 }] };
        const byId = { list: [{ id: 7, name: 'a', v: 1 }, { id: 8, name: 'a', v: 2 }] };

        expect(pathChoices(same).map((choice) => choice.value)).toContain('$.list[1].v');
        expect(pathChoices(byId).find((choice) => choice.value === '$.list[?@.id == 8].v')?.label).toBe('list › a › v');
    });

    it('stops at 20 items of a list and at 500 values', () => {
        expect(pathChoices({ list: Array.from({ length: 50 }, (_, index) => index) })).toHaveLength(20);
        expect(pathChoices(Object.fromEntries(Array.from({ length: 900 }, (_, index) => [`v${index}`, index])))).toHaveLength(500);
    });
});

describe('a value as tiles get it', () => {
    it.each([['21.4', 21.4], ['-3', -3], ['007', '007'], ['on', 'on'], ['', ''], [true, true], [[1, 2], '[1,2]']])('%j is %j', (value, shown) => {
        expect(shownValue(value)).toEqual(shown);
    });
});

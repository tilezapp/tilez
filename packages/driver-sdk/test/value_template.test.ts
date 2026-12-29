import { describe, expect, it } from 'vitest';
import { filledJson, filledMessage, filledText, jsonToCheck, messageProblem, takesValue } from '../src/value_template.ts';

// `{value}` in what a source sends (docs/specs/thermostat-tile.md TV-14).

describe('a value in JSON', () => {
    it('is what it is outside quotes, and text in them', () => {
        expect(filledJson('{"zone": 1, "setpoint": {value}}', 21.5)).toBe('{"zone": 1, "setpoint": 21.5}');
        expect(filledJson('{"mode": {value}}', 'heat')).toBe('{"mode": "heat"}');
        expect(filledJson('{"mode": "{value}"}', 'heat')).toBe('{"mode": "heat"}');
        expect(filledJson('{"text": "to {value} °C", "raw": {value}}', 21)).toBe('{"text": "to 21 °C", "raw": 21}');
        expect(filledJson('{"on": {value}}', true)).toBe('{"on": true}');
    });

    it('is a number where a text says one, but not where it only looks like one', () => {
        expect(filledJson('[{value}]', '21')).toBe('[21]');
        expect(filledJson('[{value}]', '007')).toBe('["007"]');
        expect(filledJson('["{value}"]', '21')).toBe('["21"]');
    });

    it('stays inside its quotes, whatever it holds', () => {
        const value = 'a "b" \\ $& {value}';

        expect(JSON.parse(filledJson('{"one": "{value}", "two": {value}}', value))).toEqual({ one: value, two: value });
        expect(filledJson('{"quoted \\" {value}": 1}', 'x')).toBe('{"quoted \\" x": 1}');
    });

    it('is checked with a number as long as its place, so that a position stays the same', () => {
        expect(jsonToCheck('{"a": {value}}')).toBe('{"a": 1000000}');
    });
});

describe('a message with a value', () => {
    it('is JSON where it is JSON, else text', () => {
        expect(filledMessage('{"mode": {value}}', 'heat')).toBe('{"mode": "heat"}');
        expect(filledMessage('SET {value}', 'heat')).toBe('SET heat');
        expect(filledMessage('{value}', 'heat')).toBe('heat');
        expect(filledText('{value}/{value}', 2)).toBe('2/2');
    });

    it('says what is wrong with it', () => {
        expect(messageProblem('{"setpoint": {value}}')).toBeUndefined();
        expect(messageProblem('{value}')).toBeUndefined();
        expect(messageProblem('SET {value}')).toBeUndefined();
        expect(messageProblem('{"setpoint": 21}')).toBe('Put {value} where the value goes');
        expect(messageProblem('{"setpoint": {value}')).toBe('This is not valid JSON');
        expect(takesValue(undefined)).toBe(false);
    });
});

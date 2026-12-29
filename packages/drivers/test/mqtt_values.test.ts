import { describe, expect, it } from 'vitest';
import { utf8Decode, utf8Encode } from '@tilez/util';
import { commandPayload, jsonValue, MAX_PAYLOAD_BYTES, partOf, readPayload, switchWord, valueOf, valuesIn } from '../src/mqtt_values.ts';

const read = (text: string) : unknown => {
    const payload = readPayload(utf8Encode(text));

    return payload.ok ? payload.raw : payload.reason;
};

describe('what a message says (mqtt-driver.md MQ-6, MQ-7)', () => {
    it.each([
        ['82', 82], ['-68', -68], [' 21.50\n', 21.5], ['+3', 3], ['.5', 0.5], ['1e3', 1000],
        ['true', true], ['null', null], ['"quoted"', 'quoted'], ['{"a":1}', { a: 1 }], ['[1,2]', [1, 2]],
        ['online', 'online'], ['ON', 'ON'], ['NaN', 'NaN'], ['21.5 °C', '21.5 °C'], ['{broken', '{broken'], ['2026-12-24', '2026-12-24'],
    ])('reads %j', (text, expected) => {
        expect(read(text)).toEqual(expected);
    });

    it('says why a message has no value', () => {
        expect(read('')).toBe('its last message was empty');
        expect(readPayload(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toEqual({ ok: false, reason: 'its message is not text' });
        expect(readPayload(new Uint8Array(MAX_PAYLOAD_BYTES + 1).fill(49))).toEqual({ ok: false, reason: 'its message is too large to show' });
    });

    it('gives tiles on and off in lower case, and lists as text', () => {
        expect(['ON', 'Off', 'on', true, 5, 'Online', [1, 2]].map(valueOf)).toEqual(['on', 'off', 'on', true, 5, 'Online', '[1,2]']);
    });

    it('finds the values in JSON by their path, opening objects and leaving out lists', () => {
        const message = { state: 'ON', 'a.b': 1, ENERGY: { Power: 12, Phase: { L1: 4 } }, list: [1] };

        expect([...valuesIn(message)]).toEqual([['state', 'ON'], ['a.b', 1], ['ENERGY.Power', 12], ['ENERGY.Phase.L1', 4]]);
        expect(partOf(message, 'ENERGY.Phase.L1')).toBe(4);
        expect(partOf(message, 'nothing')).toBeUndefined();
        expect(partOf(21, 'state')).toBeUndefined();
        expect(partOf(message, undefined)).toBe(message);
    });
});

describe('what a command sends (MQ-10)', () => {
    it('switches in the words the topic uses', () => {
        const pairs = ['OFF', 'on', 'Off', false, 'True', 0, undefined, 'idle'].map((current) => [switchWord(true, current), switchWord(false, current)]);

        expect(pairs).toEqual([['ON', 'OFF'], ['on', 'off'], ['On', 'Off'], [true, false], ['True', 'False'], [1, 0], ['ON', 'OFF'], ['ON', 'OFF']]);
    });

    it('sends the value itself, or JSON with the value at its path', () => {
        expect(utf8Decode(commandPayload('ON', undefined))).toBe('ON');
        expect(utf8Decode(commandPayload(21.5, undefined))).toBe('21.5');
        expect(utf8Decode(commandPayload(true, undefined))).toBe('true');
        expect(utf8Decode(commandPayload('OFF', 'state'))).toBe('{"state":"OFF"}');
        expect(utf8Decode(commandPayload(3, 'color.x'))).toBe('{"color":{"x":3}}');
    });

    it('puts a number typed as text in JSON as a number, unless the topic holds texts', () => {
        expect(jsonValue('21', 19)).toBe(21);
        expect(jsonValue('21', undefined)).toBe(21);
        expect(jsonValue('21', 'eco')).toBe('21');
        expect(jsonValue('eco', 19)).toBe('eco');
    });
});

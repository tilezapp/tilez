import { describe, expect, it } from 'vitest';
import { growingNote, readForm, typedExample } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { optionDetail, typedChoice } from '../../src/forms/form_rows.tsx';

// A listed field that may also be typed (mqtt-driver.md MQ-5): an MQTT topic the list does not have.

describe('a choice that may be typed', () => {
    const topics = [{ value: 'tank/north/level', label: 'tank/north/level' }];

    it('is what was typed, unless the list has it or nothing was typed', () => {
        expect(typedChoice(' meter/power ', topics)).toBe('meter/power');
        expect(typedChoice('tank/north', topics)).toBe('tank/north');
        expect(typedChoice('tank/north/level', topics)).toBeUndefined();
        expect(typedChoice('  ', topics)).toBeUndefined();
    });

    it('shows what one would type under a name in words, only where it may be typed', () => {
        const temperature = { value: '$.current.temperature', label: 'current › temperature', detail: '21.4' };

        expect(optionDetail(temperature, true)).toBe('21.4 · $.current.temperature');
        expect(optionDetail({ ...temperature, detail: undefined }, true)).toBe('$.current.temperature');
        expect(optionDetail(temperature, false)).toBe('21.4');
        expect(optionDetail({ value: 'tank/level', label: 'tank/level', detail: '3' }, true)).toBe('3');
    });

    it("is a topic and a value of its messages, the topic's list growing while it shows; not another driver's device", () => {
        const fieldsOf = (driver: 'mqtt' | 'hubitat') => readForm(BUILT_IN_MANIFESTS[driver].sourceSchema).fields;

        expect(fieldsOf('mqtt').filter((field) => typedExample(field) !== undefined).map((field) => field.name)).toEqual(['topic', 'value']);
        expect(fieldsOf('mqtt').filter((field) => growingNote(field) !== undefined).map((field) => field.name)).toEqual(['topic']);
        expect(fieldsOf('hubitat').some((field) => typedExample(field) !== undefined || growingNote(field) !== undefined)).toBe(false);
    });
});

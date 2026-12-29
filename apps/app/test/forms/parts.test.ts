import { describe, expect, it } from 'vitest';
import type { FormField } from '@tilez/driver-sdk';
import { optionsFormOf } from '../../src/editing/tile_forms.ts';
import { isStandard, losesSettings, withPart } from '../../src/forms/parts.ts';

// A tile's parts, turned on and off by the switch in their group (editor-usability.md EU-6).

const START = { min: 0, max: 100 };
const DIAL = { min: 0, max: 50 };

/** The fields of a value tile's part. */
function fieldsOf(name: 'gauge' | 'sparkline') : readonly FormField[] {
    const part = optionsFormOf('value').fields.find((field) => field.name === name);

    return part?.kind === 'group' ? part.form.fields : [];
}

describe('a part\'s switch', () => {
    it('turned on, starts the part as its schema says, and off, takes it away', () => {
        expect(withPart({ unit: '°C' }, 'gauge', true, START, undefined)).toEqual({ unit: '°C', gauge: START });
        expect(withPart({ unit: '°C', gauge: START }, 'gauge', false, START, undefined)).toEqual({ unit: '°C' });
        expect(withPart({ gauge: DIAL }, 'gauge', true, START, undefined)).toEqual({ gauge: DIAL });
        // A trend with nothing set is one all the same.
        expect(withPart({ sparkline: {} }, 'sparkline', true, {}, undefined)).toEqual({ sparkline: {} });
    });

    it('leaves a style\'s part out, and brings the style\'s back', () => {
        expect(withPart({ gauge: DIAL }, 'gauge', false, START, DIAL)).toEqual({});
        expect(withPart({}, 'gauge', true, START, DIAL)).toEqual({ gauge: DIAL });
    });

    it('asks before it loses settings only', () => {
        const isSet = (...names: string[]) => (name: string) : boolean => names.includes(name);

        expect(losesSettings(fieldsOf('gauge'), { min: 0, max: 40 }, START, isSet('max'))).toBe(true);
        expect(losesSettings(fieldsOf('gauge'), START, START, isSet('max'))).toBe(false);
        // What a style gives is not the tile's own.
        expect(losesSettings(fieldsOf('gauge'), DIAL, START, isSet())).toBe(false);
        // A trend as read back from the file, its defaults filled in.
        expect(losesSettings(fieldsOf('sparkline'), { color: '#ffffff', lineWidth: 1, fill: false, placement: 'below' }, {}, isSet())).toBe(false);
        expect(losesSettings(fieldsOf('sparkline'), { source: 'sparkline' }, {}, isSet())).toBe(true);
        expect(losesSettings(fieldsOf('sparkline'), undefined, {}, isSet())).toBe(false);
    });

    it('says "Standard" of a part with its defaults only', () => {
        expect(isStandard(fieldsOf('sparkline'), {})).toBe(true);
        expect(isStandard(fieldsOf('sparkline'), { color: '#ffffff', lineWidth: 1, fill: false, placement: 'below' })).toBe(true);
        expect(isStandard(fieldsOf('sparkline'), { fill: true })).toBe(false);
        expect(isStandard(fieldsOf('gauge'), START)).toBe(false);
    });
});

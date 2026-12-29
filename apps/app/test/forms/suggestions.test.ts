import { describe, expect, it } from 'vitest';
import { suggestionsFor } from '../../src/forms/suggestions.ts';

// The values a field offers to pick (number-fields.md NF-4, NF-6).

describe('values to pick (NF-4)', () => {
    it('knows units, number formats named by an example, and time zones', () => {
        expect(suggestionsFor('unit')?.map((each) => each.value)).toEqual(expect.arrayContaining(['°C', 'W', 'kWh', '%']));
        expect(suggestionsFor('number-format')?.find((each) => each.value === '0.0')?.label).toMatch(/^21.4$/);
        expect(suggestionsFor('time-zone')?.some((each) => each.value === 'Europe/Brussels')).toBe(true);
    });

    it("takes a schema's own values, and nothing from a name it does not know", () => {
        expect(suggestionsFor(['1h', '24h'])).toEqual([{ value: '1h', label: '1h' }, { value: '24h', label: '24h' }]);
        expect(suggestionsFor('colors')).toBeUndefined();
        expect(suggestionsFor(undefined)).toBeUndefined();
    });
});

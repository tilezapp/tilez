import { describe, expect, it } from 'vitest';
import { readForm } from '@tilez/driver-sdk';
import { filledBySource, titleFromSource, valueTile, valueTileOptions } from '../../../src/drivers/setup/value_tiles.ts';

describe('a value tile from a Choose step (driver-setup DS-9)', () => {
    it('takes the unit, and as many decimals as the system shows, fixed (QS-4, QS-5)', () => {
        expect(valueTileOptions({ kind: 'number', unit: 'V', decimals: 3 })).toEqual({ unit: 'V', numberFormat: '0.000' });
        expect(valueTileOptions({ kind: 'number', unit: '%', decimals: 0 })).toEqual({ unit: '%', numberFormat: '0' });
        expect(valueTileOptions({ kind: 'number', decimals: 1 })).toEqual({ numberFormat: '0.0' });
    });

    it('keeps the tile\'s defaults for what the driver does not give, or gives oddly', () => {
        expect(valueTileOptions({ kind: 'number', unit: 'W' })).toEqual({ unit: 'W' });
        expect(valueTileOptions({ kind: 'number' })).toBeUndefined();
        expect(valueTileOptions(undefined)).toBeUndefined();
        expect(valueTileOptions({ kind: 'number', decimals: 10 })).toBeUndefined();
        expect(valueTileOptions({ kind: 'number', decimals: 1.5 })).toBeUndefined();
        expect(valueTileOptions({ kind: 'number', decimals: -1 })).toBeUndefined();
    });

    it('offers a value tile with its options, and without where there are none', () => {
        expect(valueTile({ entity: 'sensor.power' }, { kind: 'number', unit: 'W', decimals: 0 })).toEqual({ type: 'value', params: { entity: 'sensor.power' }, options: { unit: 'W', numberFormat: '0' } });
        expect(valueTile({ entity: 'sensor.power' }, { kind: 'number' })).toEqual({ type: 'value', params: { entity: 'sensor.power' } });
    });
});

describe('a source picked in a tile\'s dialog (driver-setup DS-9, QS-3)', () => {
    const form = readForm({
        type: 'object',
        properties: { source: { type: 'string' }, unit: { type: 'string', default: '' }, numberFormat: { type: 'string', default: '0' } },
    });
    const voltage = { kind: 'number' as const, unit: 'V', decimals: 3 };
    const current = { kind: 'number' as const, unit: 'mA', decimals: 2 };

    it('fills the unit and the number format while they are at their defaults', () => {
        expect(filledBySource(form, {}, voltage)).toEqual({ unit: 'V', numberFormat: '0.000' });
        expect(filledBySource(form, { unit: '', numberFormat: '0' }, voltage)).toEqual({ unit: 'V', numberFormat: '0.000' });
    });

    it('never changes what was set by hand', () => {
        expect(filledBySource(form, { unit: 'volt', numberFormat: '0.0' }, voltage)).toBeUndefined();
        expect(filledBySource(form, { unit: 'volt' }, voltage)).toEqual({ numberFormat: '0.000' });
    });

    it('replaces what an earlier source filled, and takes it back for a source that gives none', () => {
        const before = { unit: 'V', numberFormat: '0.000' };

        expect(filledBySource(form, before, current, before)).toEqual({ unit: 'mA', numberFormat: '0.00' });
        expect(filledBySource(form, before, { kind: 'number' }, before)).toEqual({ unit: '', numberFormat: '0' });
        expect(filledBySource(form, {}, { kind: 'number' }, {})).toBeUndefined();
    });

    it("replaces a saved tile's unit and format where they are its earlier source's, not where set by hand", () => {
        const earlier = valueTileOptions(voltage);

        expect(filledBySource(form, { unit: 'V', numberFormat: '0.000' }, current, earlier)).toEqual({ unit: 'mA', numberFormat: '0.00' });
        expect(filledBySource(form, { unit: 'kW', numberFormat: '0.000' }, current, earlier)).toEqual({ numberFormat: '0.00' });
    });

    it('fills only what the form has beside the slot', () => {
        const formatOnly = readForm({ type: 'object', properties: { source: { type: 'string' }, numberFormat: { type: 'string', default: '0.0' } } });

        expect(filledBySource(formatOnly, {}, voltage)).toEqual({ numberFormat: '0.000' });
    });
});

describe('a new tile named after what its source reads (driver-setup DS-10)', () => {
    it("takes the reading's name while the title is its type's, or none", () => {
        expect(titleFromSource('Value', 'Value', undefined, 'Sensor Voltage')).toBe('Sensor Voltage');
        expect(titleFromSource(undefined, 'Value', undefined, 'Sensor Voltage')).toBe('Sensor Voltage');
        expect(titleFromSource('', 'Value', undefined, '  Sensor Voltage ')).toBe('Sensor Voltage');
    });

    it('follows another source while the title is still what the first one named it', () => {
        expect(titleFromSource('Sensor Voltage', 'Value', 'Sensor Voltage', 'Loop Current')).toBe('Loop Current');
    });

    it('never changes a title typed by hand, and needs a name', () => {
        expect(titleFromSource('Tank', 'Value', 'Sensor Voltage', 'Loop Current')).toBeUndefined();
        expect(titleFromSource('Tank', 'Value', undefined, 'Loop Current')).toBeUndefined();
        expect(titleFromSource('Value', 'Value', undefined, undefined)).toBeUndefined();
        expect(titleFromSource('Value', 'Value', undefined, ' ')).toBeUndefined();
    });
});

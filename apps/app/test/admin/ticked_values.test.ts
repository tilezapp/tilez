import { describe, expect, it } from 'vitest';
import { formFor, isFormComplete, readForm, type Form } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { tickedValues } from '../../src/admin/ticked_values.ts';

// What the logging dialog offers with check marks (data-logging spec DL-5), for the built-in drivers.

const formOf = (driver: keyof typeof BUILT_IN_MANIFESTS) : Form => formFor(readForm(BUILT_IN_MANIFESTS[driver].sourceSchema), 'reading');
const namesOf = (form: Form) : string[] => form.fields.map((field) => field.name);

describe('the values ticked for logging', () => {
    it('are a device\'s, after the device', () => {
        const { last, upstream } = tickedValues(formOf('hubitat'), {});

        expect(last?.name).toBe('attribute');
        expect(namesOf(upstream)).toEqual(['device']);
    });

    it('are a Homey device\'s, or its variables, by the way taken', () => {
        const form = formOf('homey');
        const device = tickedValues(form, {});

        expect(device.last?.title).toBe('Value');
        expect(device.upstream.alternatives?.map((way) => namesOf(way.form))).toEqual([['device'], ['device', 'capability']]);
        expect(isFormComplete(device.upstream, {})).toBe(false);
        expect(isFormComplete(device.upstream, { device: 'lamp' })).toBe(true);

        const variable = tickedValues(form, { device: 'variables' });

        expect(variable.last?.title).toBe('Variable');
        expect(isFormComplete(variable.upstream, { device: 'variables' })).toBe(true);
    });

    it('are those of a part of evcc, but not its tariffs, which take what to show of them', () => {
        const form = formOf('evcc');

        expect(tickedValues(form, { part: 'grid' }).last?.name).toBe('value');
        expect(tickedValues(form, { tariff: 'grid' })).toEqual({ last: undefined, upstream: form });
    });

    it('are none where a value takes more than a check mark (InfluxDB)', () => {
        const form = formOf('influx');

        expect(tickedValues(form, { measurement: 'inverter' })).toEqual({ last: undefined, upstream: form });
        expect(tickedValues(form, { query: 'select 1' })).toEqual({ last: undefined, upstream: form });
    });
});

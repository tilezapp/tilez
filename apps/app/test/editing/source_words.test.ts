import { describe, expect, it } from 'vitest';
import { readForm, type Choice } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import type { DataSource } from '@tilez/model';
import { askSourceWords, knownSourceWords, sourceWordsOf, type SourceAsker } from '../../src/editing/source_words.ts';

// A data source in words (editor-usability.md EU-30).

const FORM = readForm({
    type: 'object',
    properties: {
        device: { type: 'string', title: 'Device', 'x-choices': true },
        value: { type: 'string', title: 'Value', 'x-choices': true, 'x-dependsOn': ['device'] },
        refreshInterval: { type: 'number', title: 'Refresh every' },
    },
});

const SOURCE: DataSource = { connection: 'home', params: { device: 'kitchen-sensor', value: 'temperature' } };

/** A driver that calls the source `label`, if given, and lists `choices` for each field. */
function driver(label: string | undefined, choices: Readonly<Record<string, readonly Choice[]>>) : SourceAsker {
    return {
        describe: async () => (label === undefined ? {} : { label }),
        ask: async (_connection: string, question: { parameter?: string }) => choices[question.parameter ?? ''] ?? [],
    } as unknown as SourceAsker;
}

describe('a data source in words', () => {
    it('is what its driver calls it, where it says', async () => {
        expect(await sourceWordsOf(SOURCE, driver('Kitchen temperature', {}), FORM)).toBe('Kitchen temperature');
    });

    it('is else the labels of its listed choices, in the form\'s order', async () => {
        const choices = {
            device: [{ value: 'living-sensor', label: 'Living room sensor' }, { value: 'kitchen-sensor', label: 'Kitchen sensor' }],
            value: [{ value: 'temperature', label: 'Temperature' }],
        };

        expect(await sourceWordsOf(SOURCE, driver(undefined, choices), FORM)).toBe('Kitchen sensor · Temperature');
    });

    it('says what is in its lists, such as the filters of an InfluxDB value', async () => {
        const form = readForm(BUILT_IN_MANIFESTS.influx.sourceSchema);
        const choices = { measurement: [{ value: 'climate', label: 'climate' }], field: [{ value: 'temperature', label: 'temperature' }] };
        const where = [{ tag: 'room', value: 'kitchen' }, { tag: 'floor', op: '!=', value: '1' }];
        const source: DataSource = { connection: 'influx', params: { measurement: 'climate', field: 'temperature', where } };

        expect(await sourceWordsOf(source, driver(undefined, choices), form)).toBe('climate · temperature · room · kitchen · floor · Is not · 1');
    });

    it('is nothing where the driver gives neither', async () => {
        expect(await sourceWordsOf(SOURCE, driver(undefined, { device: [{ value: 'other', label: 'Other' }] }), FORM)).toBeNull();
    });

    it('is asked again through a new live data while the old one\'s question is under way', async () => {
        // A new source in edit mode starts a new live data; the old one stops, and its question fails late.
        const source: DataSource = { connection: 'home', params: { device: 'kitchen-sensor', value: 'humidity' } };
        let failOld = () : void => {};
        const old = {
            describe: () => new Promise((_resolve, reject) => {
                failOld = () => reject(new Error('the connection was closed'));
            }),
            ask: () => Promise.reject(new Error('the connection was closed')),
        } as unknown as SourceAsker;
        const fresh = driver(undefined, { device: [{ value: 'kitchen-sensor', label: 'Kitchen sensor' }], value: [{ value: 'humidity', label: 'Humidity' }] });

        askSourceWords(source, old, FORM);
        askSourceWords(source, fresh, FORM);
        failOld();

        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(knownSourceWords(source)).toBe('Kitchen sensor · Humidity');
    });
});

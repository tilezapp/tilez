import { describe, expect, it } from 'vitest';
import { activeAlternative, asksWith, chooseAlternative, fieldState, fieldsInPlay, formFor, isFormComplete, readForm, setField, summarize, takesOnlyChoice, withFixedValues, type FormField } from '../src/forms.ts';

const listed = (title: string, extra: Record<string, unknown> = {}) : Record<string, unknown> => ({ type: 'string', title, 'x-choices': true, ...extra });

/** InfluxDB as E6b declares it: two ways, and "Refresh every" beside them. */
const INFLUX = {
    type: 'object',
    properties: { refreshInterval: { type: 'number', title: 'Refresh every' } },
    oneOf: [
        {
            title: 'Measurement and field',
            properties: {
                measurement: listed('Measurement'),
                field: listed('Field', { 'x-dependsOn': ['measurement'] }),
                func: { type: 'string', enum: ['last', 'mean', 'max'], title: 'Function' },
                period: { type: 'string', title: 'Period', 'x-showWhen': { func: ['mean', 'max'] } },
            },
            required: ['measurement', 'field'],
        },
        { title: 'Query', properties: { query: { type: 'string', title: 'Query' } }, required: ['query'] },
    ],
};

const byName = (fields: readonly FormField[], name: string) : FormField => fields.find((field) => field.name === name)!;

describe('reading a form', () => {
    it('reads kinds of fields, sub-forms, lists and fixed values', () => {
        const form = readForm({
            type: 'object',
            properties: {
                tag: { const: 'device' },
                device: listed('Device'),
                mode: { type: 'string', enum: ['heat', 'cool'] },
                level: { type: 'integer' },
                enabled: { type: 'boolean', title: 'Enabled' },
                where: { type: 'array', title: 'Tags', items: { type: 'object', properties: { tag: listed('Tag') } } },
                schedule: { type: 'object', title: 'Schedule', properties: { from: { type: 'string' } } },
                settings: { type: 'object', 'x-form': 'driver' },
            },
            required: ['device'],
        });

        expect(form.fields.map((field) => `${field.name}:${field.kind}`)).toEqual(['tag:fixed', 'device:choice', 'mode:choice', 'level:text', 'enabled:toggle', 'where:list', 'schedule:group', 'settings:driverForm']);
        expect(byName(form.fields, 'device').isRequired).toBe(true);
        expect(byName(form.fields, 'level')).toMatchObject({ kind: 'text', valueType: 'number' });
    });

    it('keeps each field\'s schema and default, and reads a union of plain values as a text', () => {
        const form = readForm({
            type: 'object',
            properties: {
                icon: { type: 'string', default: 'lightbulb', 'x-hint': 'icon' },
                argument: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
        });

        expect(byName(form.fields, 'icon')).toMatchObject({ kind: 'text', defaultValue: 'lightbulb', schema: { 'x-hint': 'icon' } });
        expect(byName(form.fields, 'argument')).toMatchObject({ kind: 'text', valueType: 'string' });
    });

    it('reads an object marked x-json as one field edited as JSON, not a sub-form', () => {
        const form = readForm({
            type: 'object',
            properties: { chartOptions: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {}, title: 'Chart.js options', 'x-json': true } },
        });

        expect(form.fields[0]).toMatchObject({ kind: 'json', title: 'Chart.js options', isRequired: false });
    });

    it("reads alternatives, and zod's optional as the field itself", () => {
        const form = readForm(INFLUX);

        expect(form.alternatives?.map((alternative) => alternative.title)).toEqual(['Measurement and field', 'Query']);
        expect(readForm({ type: 'object', properties: { a: { anyOf: [{ type: 'string', title: 'A' }, { type: 'null' }] } } }).fields[0]).toMatchObject({ kind: 'text', title: 'A' });
    });

    it('keeps the rule from before for a schema that declares no dependencies: each listed field waits for those before it', () => {
        const form = readForm({ type: 'object', properties: { tag: { const: 'device' }, tagValue: listed('Meter'), attribute: listed('Reading'), interval: { type: 'number' } } });

        expect(form.fields.map((field) => field.dependsOn)).toEqual([[], [], ['tagValue'], []]);
    });
});

describe('what shows and what waits (F-4)', () => {
    const form = readForm(INFLUX);

    it('grays a field until what it depends on has a value, saying what it waits for', () => {
        const fields = fieldsInPlay(form, {});

        expect(fieldState(byName(fields, 'field'), fields, {})).toEqual({ status: 'waiting', waitingFor: ['Measurement'] });
        expect(fieldState(byName(fields, 'field'), fields, { measurement: 'inverter' })).toEqual({ status: 'shown' });
    });

    it('hides a field unless another has given values', () => {
        const fields = fieldsInPlay(form, {});

        expect(fieldState(byName(fields, 'period'), fields, { func: 'last' }).status).toBe('hidden');
        expect(fieldState(byName(fields, 'period'), fields, { func: 'mean' }).status).toBe('shown');
    });

    it('looks up a field of the form around with ../', () => {
        const field: FormField = { name: 'tag', title: 'Tag', isRequired: false, dependsOn: ['../measurement'], kind: 'text', valueType: 'string', schema: {} };

        expect(fieldState(field, [field], {}, [{}]).status).toBe('waiting');
        expect(fieldState(field, [field], {}, [{ measurement: 'm' }]).status).toBe('shown');
    });
});

describe('a form for one use (`x-for`)', () => {
    const names = (form: ReturnType<typeof readForm>) : string[] => form.fields.map((field) => field.name);

    it('is the device alone for commands, and everything else otherwise, where a driver marks nothing', () => {
        const form = readForm({ type: 'object', properties: { tag: { const: 'device' }, device: listed('Device'), attribute: listed('Value') }, required: ['device'] });

        expect(names(formFor(form, 'commands'))).toEqual(['tag', 'device']);
        expect(names(formFor(form, 'reading'))).toEqual(['tag', 'device', 'attribute']);
        expect(formFor(form, 'both')).toEqual(form);
    });

    it('keeps each way\'s own fields', () => {
        const form = formFor(readForm(INFLUX), 'commands');

        expect(form.fields).toEqual([]);
        expect(form.alternatives?.map((way) => names(way.form))).toEqual([['measurement', 'field'], ['query']]);
    });

    it('leaves out what is for the other use; what is for commands is then needed, and waits for nothing that is gone', () => {
        const form = readForm({ type: 'object', properties: { topic: listed('Topic', { 'x-for': 'reading', 'x-dependsOn': [] }), to: { type: 'string', 'x-for': 'commands', 'x-dependsOn': ['topic'] } }, required: ['topic'] });

        expect(names(formFor(form, 'reading'))).toEqual(['topic']);
        expect(formFor(form, 'commands').fields).toMatchObject([{ name: 'to', isRequired: true, dependsOn: [] }]);
        expect(form.fields[1]).toMatchObject({ name: 'to', isRequired: false, dependsOn: ['topic'] });
    });
});

describe('a request, to show or to send (http-api-driver.md HA-7, HA-12)', () => {
    const form = readForm({
        type: 'object',
        properties: {
            method: listed('Method', { 'x-for': 'sending', 'x-onlyChoice': 'taken' }),
            values: { type: 'object', 'x-form': 'driver', 'x-for': 'both' },
            body: { type: 'string', 'x-for': 'sending', 'x-optional': true, 'x-showWhen': { method: ['POST'] } },
            path: listed('Value', { 'x-for': 'reading', 'x-dependsOn': [], 'x-asksWith': ['values'] }),
        },
        required: ['path'],
    });
    const names = (use: Parameters<typeof formFor>[1]) : string[] => formFor(form, use).fields.map((field) => `${field.name}${field.isRequired ? '*' : ''}`);

    it('has what is only for sending only for a tile that shows nothing', () => {
        expect(names('commands')).toEqual(['method*', 'values', 'body']);
        expect(names('reading')).toEqual(['values', 'path*']);
        expect(names('both')).toEqual(['values', 'path*']);
    });

    it('asks a field\'s choices with others, without waiting for them or clearing it', () => {
        const [method, , , path] = form.fields;

        expect(asksWith(path!)).toEqual(['values']);
        expect(asksWith(method!)).toEqual([]);
        expect(takesOnlyChoice(method!)).toBe(true);
        expect(takesOnlyChoice(path!)).toBe(false);
        expect(fieldState(path!, form.fields, {})).toEqual({ status: 'shown' });
        expect(setField(form, { values: { room: 'a' }, path: '$.x' }, 'values', { room: 'b' })).toEqual({ values: { room: 'b' }, path: '$.x' });
    });
});

describe('changing values', () => {
    const form = readForm(INFLUX);

    it('keeps a listed choice that depends on a changed field, for the form to check against its new choices', () => {
        const value = { measurement: 'inverter', field: 'pv_power', func: 'mean', period: '24h', refreshInterval: 5 };

        expect(setField(form, value, 'measurement', 'grid')).toEqual({ measurement: 'grid', field: 'pv_power', func: 'mean', period: '24h', refreshInterval: 5 });
        // Cleared, what waits on it goes.
        expect(setField(form, value, 'measurement', undefined)).toEqual({ func: 'mean', period: '24h', refreshInterval: 5 });
    });

    it('clears what depends on a changed field when it is not a listed choice, and keeps what depends on a kept one', () => {
        const chain = readForm({
            type: 'object',
            properties: {
                kind: listed('What'),
                item: listed('Which', { 'x-dependsOn': ['kind'] }),
                value: listed('Value', { 'x-dependsOn': ['item'] }),
                read: { type: 'string', enum: ['now', 'history'], 'x-dependsOn': ['kind'] },
            },
        });
        const value = { kind: 'light', item: 'Desk', value: 'level', read: 'now' };

        expect(setField(chain, value, 'kind', 'room')).toEqual({ kind: 'room', item: 'Desk', value: 'level' });
        // The form found "Desk" not among the rooms: what depends on it goes with it.
        expect(setField(chain, { kind: 'room', item: 'Desk', value: 'level' }, 'item', undefined)).toEqual({ kind: 'room' });
    });

    it('clears a field its new value hides, and keeps one it still shows', () => {
        const value = { measurement: 'm', field: 'f', func: 'mean', period: '24h' };

        expect(setField(form, value, 'func', 'max')).toMatchObject({ period: '24h' });
        expect(setField(form, value, 'func', 'last')).not.toHaveProperty('period');
    });

    it('clears what a sub-form takes from a changed field around it', () => {
        const nested = readForm({
            type: 'object',
            properties: {
                measurement: listed('Measurement', { 'x-dependsOn': [] }),
                where: { type: 'array', items: { type: 'object', properties: { tag: listed('Tag', { 'x-dependsOn': ['../measurement'] }), value: { type: 'string' } } } },
            },
        });

        expect(setField(nested, { measurement: 'a', where: [{ tag: 't', value: 'v' }] }, 'measurement', 'b')).toEqual({ measurement: 'b', where: [{ value: 'v' }] });
    });

    it("takes a way from its values, and choosing another clears the first way's fields", () => {
        expect(activeAlternative(form, {})).toBe(0);
        expect(activeAlternative(form, { query: 'select 1' })).toBe(1);

        // A field that both ways have tells nothing, one of a way's own does (a thermostat's gauge, and its temperature).
        const shared = readForm({ anyOf: [
            { type: 'object', properties: { device: { type: 'string' }, gauge: { type: 'string' } } },
            { type: 'object', properties: { temperature: { type: 'string' }, gauge: { type: 'string' } } },
        ] });

        expect(activeAlternative(shared, { gauge: 'dial', temperature: 'room' })).toBe(1);
        expect(activeAlternative(shared, { gauge: 'dial', device: 'hall' })).toBe(0);
        expect(activeAlternative(shared, { gauge: 'dial' })).toBe(0);
        expect(chooseAlternative(form, { measurement: 'm', field: 'f', refreshInterval: 5 }, 1)).toEqual({ refreshInterval: 5 });
    });

    it('takes the way whose fixed field the value has, and clears the fields two such ways share', () => {
        const told = readForm({
            type: 'object',
            properties: { refreshInterval: { type: 'number' }, flow: listed('Flow', { 'x-for': 'starting', 'x-dependsOn': [] }) },
            anyOf: [
                { type: 'object', title: 'Device', properties: { device: listed('Device', { 'x-dependsOn': [] }), value: listed('Value', { 'x-dependsOn': ['device'] }) }, required: ['device'] },
                { type: 'object', title: 'Variable', properties: { device: { const: 'variables' }, value: listed('Variable', { 'x-dependsOn': [] }) }, required: ['device', 'value'] },
            ],
        });

        expect(activeAlternative(told, {})).toBe(0);
        expect(activeAlternative(told, { device: 'lamp', value: 'on' })).toBe(0);
        expect(activeAlternative(told, { device: 'variables', value: 'volume' })).toBe(1);
        expect(activeAlternative(told, { device: 'variables' })).toBe(1);

        expect(chooseAlternative(told, { device: 'lamp', value: 'on', refreshInterval: 5 }, 1)).toEqual({ device: 'variables', refreshInterval: 5 });
        expect(chooseAlternative(told, { device: 'variables', value: 'volume' }, 0)).toEqual({});
        // Chosen again, the way keeps what it has.
        expect(chooseAlternative(told, { device: 'lamp', value: 'on' }, 0)).toEqual({ device: 'lamp', value: 'on' });

        expect(isFormComplete(told, { device: 'variables' })).toBe(false);
        expect(isFormComplete(told, { device: 'variables', value: 'volume' })).toBe(true);

        // A tile that only sends needs the device, or the variable; a flow has no ways.
        expect(formFor(told, 'commands').alternatives?.map((way) => way.form.fields.map((field) => field.name))).toEqual([['device'], ['device', 'value']]);
        expect(formFor(told, 'starting').alternatives).toBeUndefined();
        expect(formFor(told, 'starting').fields.map((field) => field.name)).toEqual(['flow']);
    });

    it('sets fixed fields without asking', () => {
        expect(withFixedValues(readForm({ type: 'object', properties: { tag: { const: 'device' } } }), {})).toEqual({ tag: 'device' });
    });
});

describe('a complete form', () => {
    const form = readForm(INFLUX);

    it('needs the required fields of the way taken', () => {
        expect(isFormComplete(form, { measurement: 'm' })).toBe(false);
        expect(isFormComplete(form, { measurement: 'm', field: 'f' })).toBe(true);
        expect(isFormComplete(form, {}, 1)).toBe(false);
        expect(isFormComplete(form, { query: 'select 1' })).toBe(true);
    });

    it('needs its sub-forms and list items complete too', () => {
        const nested = readForm({ type: 'object', properties: { series: { type: 'array', items: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] } } } });

        expect(isFormComplete(nested, { series: [{ source: 'a' }, {}] })).toBe(false);
        expect(isFormComplete(nested, { series: [{ source: 'a' }] })).toBe(true);
    });

    it('sums a sub-form up in a few words', () => {
        expect(summarize(form, { measurement: 'inverter', field: 'pv_power', refreshInterval: 5 })).toBe('inverter · pv_power · 5');
        expect(summarize(form, { measurement: 'inverter', field: 'pv_power' }, (field) => (field.name === 'measurement' ? 'Solar' : undefined))).toBe('Solar · pv_power');
        expect(summarize(readForm({ type: 'object', properties: { on: { type: 'boolean', title: 'Adds up' }, off: { type: 'boolean', title: 'Smooth' } } }), { on: true, off: false })).toBe('Adds up');
        // A choice by the name its value carries (`x-labels`), else the value.
        const placement = readForm({ type: 'object', properties: { placement: { type: 'string', enum: ['below', 'behind', 'beside'], 'x-labels': { below: 'Below the value', behind: 'Behind the value' } } } });
        expect(summarize(placement, { placement: 'behind' })).toBe('Behind the value');
        expect(summarize(placement, { placement: 'beside' })).toBe('beside');
    });
});

import { describe, expect, it } from 'vitest';
import { activeAlternative } from '@tilez/driver-sdk';
import { parseDashboard, type DataSource } from '@tilez/model';
import { actionProblemOf, actionTapKindOf, firstSlotOf, flowSourceOf, newSourceName, optionsFormFor, optionsFormOf, shownSourcesOf, tapKindOf, tileFormsOf, tileFormsReducer, type OptionsTile, type SourceDescribed, type TileForms, type TileFormsAction } from '../../src/editing/tile_forms.ts';

// A tile dialog's forms as state (dashboard-editor spec §5.7, tiles spec TA-6): what reaches the tile, and when.

function tileOf(tile: Record<string, unknown>) : OptionsTile {
    const parsed = parseDashboard(JSON.stringify({
        schemaVersion: 1,
        grid: { columns: 48, rows: 48 },
        connections: { hub: { driver: 'hubitat', config: { host: 'hub.test', appId: 1, token: 't' } } },
        screens: [{ name: 'Main', tiles: [{ id: 't', layout: { x: 1, y: 1, width: 4, height: 4 }, ...tile }] }],
    }));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return parsed.dashboard.screens[0]!.tiles[0] as OptionsTile;
}

const KITCHEN: DataSource = { connection: 'hub', params: { device: '1' } };
const METER: DataSource = { connection: 'hub', params: { device: '2' } };

/** A value tile reading the kitchen, with a source of its tap's that its options do not name. */
const VALUE = tileOf({ type: 'value', label: 'Kitchen', dataSources: { primary: KITCHEN, tap: METER }, options: { unit: '°C' } });

interface Step {
    readonly forms: TileForms;
    readonly tile: OptionsTile;
}

/** The forms and the tile after these actions, from the forms as the tile's dialog opens. */
function after(tile: OptionsTile, actions: readonly TileFormsAction[], isNew = false) : Step {
    return actions.reduce<Step>((step, action) => tileFormsReducer(step.forms, step.tile, isNew, action), { forms: tileFormsOf(tile), tile });
}

/** The options form's value with these changes, as the form gives it. */
const options = (step: Step, changes: Readonly<Record<string, unknown>>) : TileFormsAction => ({ kind: 'options', value: { ...step.forms.options.value, ...changes } });

/** What the driver says of the tile's own source, once it says it. */
const described = (gives: SourceDescribed['gives'], label?: string, earlierGives?: SourceDescribed['gives']) : TileFormsAction => ({
    kind: 'described',
    described: { path: ['source'], form: optionsFormOf('value'), name: 'primary', gives, earlierGives, label },
});

describe('a tile dialog\'s forms', () => {
    it('write valid options to the tile, and keep the tile while they are not valid, saying why in words', () => {
        const opened = after(VALUE, []);
        const changed = after(VALUE, [options(opened, { unit: 'kWh' })]);

        expect(changed.tile.options).toMatchObject({ unit: 'kWh' });
        expect(changed.forms.options.problem).toBeUndefined();

        const invalid = tileFormsReducer(changed.forms, changed.tile, false, options(changed, { unitSize: 10 }));

        expect(invalid.tile).toBe(changed.tile);
        expect(invalid.forms.options.problem).toMatch(/^Unit size: /);
        // The form keeps what was typed, to finish it.
        expect(invalid.forms.options.value).toMatchObject({ unitSize: 10 });
    });

    it('give the tile a source chosen for a slot once the options name it; one they stop naming goes, one they never named stays', () => {
        const opened = after(VALUE, []);
        const chosen = after(VALUE, [{ kind: 'source', name: 'trend', source: METER }]);

        // Kept, not written: the options do not name it yet.
        expect(chosen.tile.dataSources.trend).toBeUndefined();

        const named = tileFormsReducer(chosen.forms, chosen.tile, false, options(chosen, { sparkline: { source: 'trend' } }));

        expect(named.tile.dataSources.trend).toEqual(METER);

        const { sparkline: _sparkline, ...without } = named.forms.options.value;
        const dropped = tileFormsReducer(named.forms, named.tile, false, { kind: 'options', value: without });

        expect(Object.keys(dropped.tile.dataSources).sort()).toEqual(['primary', 'tap']);
        expect(opened.tile.dataSources.tap).toEqual(METER);
    });

    it('fill what a source gives beside its slot in the options as they are when the driver says it', () => {
        // The source chosen, another option changed, and only then the driver's answer: the change stays.
        const opened = after(VALUE, [{ kind: 'source', name: 'primary', source: METER }, { kind: 'commit' }]);
        const meanwhile = tileFormsReducer(opened.forms, opened.tile, false, options(opened, { caption: 'Meanwhile', unit: '' }));
        const filled = tileFormsReducer(meanwhile.forms, meanwhile.tile, false, described({ kind: 'number', unit: 'kWh', decimals: 2 }));

        expect(filled.tile.options).toMatchObject({ caption: 'Meanwhile', unit: 'kWh', numberFormat: '0.00' });
        expect(filled.tile.dataSources.primary).toEqual(METER);
    });

    it('never fill over what was set by hand; a later source changes what an earlier one filled', () => {
        const byHand = after(VALUE, [described({ kind: 'number', unit: 'kWh' })]);

        expect(byHand.tile.options).toMatchObject({ unit: '°C' });

        const cleared = after(VALUE, []);
        const empty = tileFormsReducer(cleared.forms, cleared.tile, false, options(cleared, { unit: '' }));
        const first = tileFormsReducer(empty.forms, empty.tile, false, described({ kind: 'number', unit: 'W' }));
        const second = tileFormsReducer(first.forms, first.tile, false, described({ kind: 'number', unit: 'kW' }));

        expect(first.tile.options).toMatchObject({ unit: 'W' });
        expect(second.tile.options).toMatchObject({ unit: 'kW' });
    });

    it('name a new tile after its first source while its title is the one a source gave, and only a new tile', () => {
        const fresh = tileOf({ type: 'value', dataSources: { primary: KITCHEN } });
        const named = after(fresh, [described(undefined, 'Outside')], true);

        expect(named.tile.label).toBe('Outside');

        const renamed = tileFormsReducer(named.forms, named.tile, true, described(undefined, 'Garden'));

        expect(renamed.tile.label).toBe('Garden');

        const typed = tileFormsReducer(renamed.forms, { ...renamed.tile, label: 'Mine' }, true, described(undefined, 'Shed'));

        expect(typed.tile.label).toBe('Mine');
        expect(after(fresh, [described(undefined, 'Outside')], false).tile.label).toBeUndefined();
    });

    it('give the tile a tap once it is finished, with its own source; Nothing takes that source away', () => {
        const commanding = after(VALUE, [{ kind: 'tapKind', tapKind: 'command' }]);

        expect(commanding.tile.tap).toBeUndefined();
        expect(commanding.forms.tap.problem).toMatch(/^On a tap, /);

        const finished = after(VALUE, [
            { kind: 'tapKind', tapKind: 'command' },
            { kind: 'tapSource', name: 'switch', source: METER },
            { kind: 'tap', value: { kind: 'command', source: 'switch', command: 'on' } },
        ]);

        expect(finished.tile.tap).toEqual({ kind: 'command', source: 'switch', command: 'on' });
        expect(finished.tile.dataSources.switch).toEqual(METER);
        expect(finished.forms.tap.problem).toBeUndefined();

        const nothing = tileFormsReducer(finished.forms, finished.tile, false, { kind: 'tapKind', tapKind: 'none' });

        expect(nothing.tile.tap).toBeUndefined();
        expect(nothing.tile.dataSources.switch).toBeUndefined();
        expect(nothing.tile.dataSources.primary).toEqual(KITCHEN);

        const screen = tileFormsReducer(nothing.forms, nothing.tile, false, { kind: 'tapKind', tapKind: 'screen' });

        expect(screen.forms.tap.problem).toBe('On a tap, Screen is not chosen');
    });

    it('turn an action tile to a screen, which takes its command and device away, and back (tiles spec TA-9)', () => {
        const action = tileOf({ type: 'action', dataSources: { primary: KITCHEN }, options: { command: 'push', argument: 2, icon: 'bell' } });
        const waiting = after(action, [{ kind: 'actionTap', tapKind: 'screen' }]);

        expect(waiting.tile.tap).toBeUndefined();
        expect(waiting.forms.tap.problem).toBe('On a tap, Screen is not chosen');
        expect(waiting.tile.options).not.toHaveProperty('command');
        expect(waiting.tile.options).not.toHaveProperty('argument');
        expect(waiting.tile.options).toMatchObject({ icon: 'bell' });
        expect(waiting.tile.dataSources).toEqual({});
        expect(optionsFormFor('action', waiting.forms).fields.map((field) => field.name)).toEqual(['icon']);

        const toSolar = tileFormsReducer(waiting.forms, waiting.tile, false, { kind: 'tap', value: { kind: 'screen', screen: 'Solar' } });

        expect(toSolar.tile.tap).toEqual({ kind: 'screen', screen: 'Solar' });
        expect(toSolar.forms.tap.problem).toBeUndefined();

        // An icon changed later brings no device back.
        const iconed = tileFormsReducer(toSolar.forms, toSolar.tile, false, { kind: 'options', value: { ...toSolar.forms.options.value, icon: 'sun' } });

        expect(iconed.tile.dataSources).toEqual({});
        expect(iconed.tile.tap).toEqual({ kind: 'screen', screen: 'Solar' });

        const back = tileFormsReducer(iconed.forms, iconed.tile, false, { kind: 'actionTap', tapKind: 'command' });

        expect(back.tile.tap).toBeUndefined();
        expect(optionsFormFor('action', back.forms).fields.map((field) => field.name)).toContain('command');
    });

    const NIGHT: DataSource = { connection: 'homey', params: { flow: 'night' } };
    const AWAY: DataSource = { connection: 'homey', params: { flow: 'away' } };

    it('give the tile a tap that starts a flow, as a command to a source of its own (tiles spec TA-10)', () => {
        const waiting = after(VALUE, [{ kind: 'tapKind', tapKind: 'flow' }]);

        expect(waiting.tile.tap).toBeUndefined();
        expect(waiting.forms.tap.problem).toBe('On a tap, Flow is not chosen');
        expect(tapKindOf(waiting.forms.tap)).toBe('flow');

        const chosen = tileFormsReducer(waiting.forms, waiting.tile, false, { kind: 'tapFlow', source: NIGHT });
        const name = chosen.tile.tap?.kind === 'command' ? chosen.tile.tap.source : '';

        expect(chosen.tile.tap).toEqual({ kind: 'command', source: name, command: 'start' });
        expect(chosen.tile.dataSources[name]).toEqual(NIGHT);
        expect(chosen.tile.dataSources.primary).toEqual(KITCHEN);
        expect(chosen.tile.label).toBe('Kitchen');
        expect(chosen.forms.tap.problem).toBeUndefined();

        // Another flow takes its place; opened again, the tile still says it starts a flow.
        const other = tileFormsReducer(chosen.forms, chosen.tile, false, { kind: 'tapFlow', source: AWAY });
        expect(other.tile.dataSources).toEqual({ ...chosen.tile.dataSources, [name]: AWAY });

        const reopened = tileFormsOf(other.tile);
        expect(tapKindOf(reopened.tap)).toBe('flow');
        expect(flowSourceOf('value', reopened)).toEqual({ name, source: AWAY });

        const command = tileFormsReducer(other.forms, other.tile, false, { kind: 'tapKind', tapKind: 'command' });
        expect(tapKindOf(command.forms.tap)).toBe('command');
        expect(command.tile.dataSources[name]).toBeUndefined();
        expect(command.tile.tap).toBeUndefined();
    });

    it('turn an action tile to a flow, which takes its command and device away, and back (TA-10)', () => {
        const action = tileOf({ type: 'action', label: 'Bell', dataSources: { primary: KITCHEN }, options: { command: 'push', argument: 2, icon: 'bell' } });
        const waiting = after(action, [{ kind: 'actionTap', tapKind: 'flow' }]);

        expect(actionTapKindOf(waiting.forms)).toBe('flow');
        expect(waiting.forms.tap.problem).toBe('On a tap, Flow is not chosen');
        expect(waiting.tile.dataSources).toEqual({});
        expect(flowSourceOf('action', waiting.forms)).toBeUndefined();

        const chosen = tileFormsReducer(waiting.forms, waiting.tile, false, { kind: 'tapFlow', source: NIGHT });

        expect(chosen.tile.options).toMatchObject({ command: 'start', icon: 'bell' });
        expect(chosen.tile.options).not.toHaveProperty('argument');
        expect(chosen.tile.dataSources).toEqual({ primary: NIGHT });
        expect(chosen.tile.tap).toBeUndefined();
        expect(chosen.forms.tap.problem).toBeUndefined();
        expect(chosen.tile.label).toBe('Bell');
        expect(optionsFormFor('action', chosen.forms).fields.map((field) => field.name)).toEqual(['icon']);

        const reopened = tileFormsOf(chosen.tile);
        expect(actionTapKindOf(reopened)).toBe('flow');
        expect(flowSourceOf('action', reopened)).toEqual({ name: 'primary', source: NIGHT });

        const screen = tileFormsReducer(chosen.forms, chosen.tile, false, { kind: 'actionTap', tapKind: 'screen' });
        expect(actionTapKindOf(screen.forms)).toBe('screen');
        expect(screen.tile.dataSources).toEqual({});

        const command = tileFormsReducer(chosen.forms, chosen.tile, false, { kind: 'actionTap', tapKind: 'command' });
        expect(actionTapKindOf(command.forms)).toBe('command');
        expect(command.tile.options).not.toHaveProperty('command');
        expect(command.tile.dataSources).toEqual({});
    });

    it('say what an action tile\'s command still needs: its data source, then the command (TA-9)', () => {
        const fresh = tileOf({ type: 'action', options: { command: 'on' } });
        expect(actionProblemOf(tileFormsOf(fresh))).toBe('Data source is not set');

        const chosen = after(fresh, [{ kind: 'source', name: 'primary', source: KITCHEN }, { kind: 'commit' }], true);
        expect(actionProblemOf(chosen.forms)).toBeUndefined();
        expect(actionProblemOf(tileFormsReducer(chosen.forms, chosen.tile, true, options(chosen, { command: undefined })).forms)).toBe('Command is not chosen');

        // A screen or a flow needs neither: the tap says what it still needs.
        const screen = tileFormsReducer(chosen.forms, chosen.tile, true, { kind: 'actionTap', tapKind: 'screen' });
        expect(actionProblemOf(screen.forms)).toBeUndefined();
        expect(actionProblemOf(after(fresh, [{ kind: 'actionTap', tapKind: 'flow' }]).forms)).toBeUndefined();

        const back = tileFormsReducer(screen.forms, screen.tile, true, { kind: 'actionTap', tapKind: 'command' });
        expect(actionProblemOf(back.forms)).toBe('Data source is not set');
    });

    it('name a new action tile after its flow, once the driver says its name', () => {
        const fresh = tileOf({ type: 'action', options: {} });
        const named = after(fresh, [{ kind: 'actionTap', tapKind: 'flow' }, { kind: 'tapFlow', source: NIGHT }, described(undefined, 'Good night')], true);

        expect(named.tile.label).toBe('Good night');
        expect(named.tile.options).toMatchObject({ command: 'start' });
        expect(named.tile.dataSources).toEqual({ primary: NIGHT });
    });
});

// Names for the sources of new slots (dashboard-editor spec §5.7).

describe('a new slot\'s source name', () => {
    it('is primary for the tile\'s own source, else the nearest option\'s name', () => {
        expect(newSourceName(['source'], new Set())).toBe('primary');
        expect(newSourceName(['graph', 'series', 1, 'source'], new Set())).toBe('series');
        expect(newSourceName(['pv'], new Set())).toBe('pv');
        expect(newSourceName(['temperature', 'source'], new Set())).toBe('temperature');
        expect(newSourceName(['rows', 0, 2, 'source'], new Set())).toBe('cell');
    });

    it('takes a number when the name is taken', () => {
        expect(newSourceName(['graph', 'series', 2, 'source'], new Set(['series', 'series-2']))).toBe('series-3');
        expect(newSourceName(['source'], new Set(['primary']))).toBe('primary-2');
    });
});

describe('a value tile\'s form', () => {
    it('has the editor\'s Decimals before its unit, as its essentials (EU-5)', () => {
        const { fields } = optionsFormOf('value');
        const names = fields.map((field) => field.name);
        const unit = names.indexOf('unit');

        expect(names[unit - 1]).toBe('decimals');
        expect(fields.filter((field) => field.schema['x-essential'] === true).map((field) => field.name)).toEqual(['decimals', 'unit']);
        // Decimals shows the number format in full: the format set marks Decimals, not More options as well.
        expect(fields.find((field) => field.name === 'decimals')?.schema['x-shows']).toBe('numberFormat');
    });

    it('asks how far back a trend goes where the app asks its connection for it (SP-14)', () => {
        const isHiddenFor = (hasOwnHistory: boolean) : boolean => {
            const trend = optionsFormFor('value', tileFormsOf(VALUE), hasOwnHistory).fields.find((field) => field.name === 'sparkline');
            const period = trend?.kind === 'group' ? trend.form.fields.find((field) => field.name === 'period') : undefined;

            expect(period).toBeDefined();

            return period?.showWhen !== undefined;
        };

        expect(isHiddenFor(false)).toBe(true);
        expect(isHiddenFor(true)).toBe(false);
    });
});

describe('the first data source a new tile asks for', () => {
    it('is the first one the tile needs', () => {
        expect(firstSlotOf('value')).toBe('source');
        expect(firstSlotOf('thermostat')).toBe('source');
    });

    it('is that of the type picked, for a thermostat (thermostat-tile.md TV-17)', () => {
        expect(firstSlotOf('thermostat', 0)).toBe('source');
        expect(firstSlotOf('thermostat', 1)).toBe('temperature/source');
    });
});

describe('a thermostat\'s form (thermostat-tile.md TV-5, TV-15)', () => {
    const THERMOSTAT = tileOf({
        type: 'thermostat',
        dataSources: { room: KITCHEN, heat: METER },
        options: { temperature: { source: 'room' }, setpoint: { source: 'heat' } },
    });
    const SEND = { name: 'send', argument: { kind: 'text', isOptional: true } } as const;
    const waysOf = (forms: TileForms) => optionsFormFor('thermostat', forms).alternatives![1]!.form;
    const groupOf = (forms: TileForms, name: string) => {
        const field = waysOf(forms).fields.find((each) => each.name === name);

        if (field?.kind !== 'group') {
            throw new Error(`no group ${name}`);
        }

        return field;
    };
    const chosenFor = (group: string, commands: SourceDescribed['commands'], name = group) : TileFormsAction => ({
        kind: 'described',
        described: { path: [group, 'source'], form: groupOf(tileFormsOf(THERMOSTAT), group).form, name, gives: undefined, commands, earlierGives: undefined, label: undefined },
    });

    it('are those of separate values for a saved tile, though both kinds have a gauge', () => {
        const form = optionsFormOf('thermostat');

        expect(activeAlternative(form, tileFormsOf(THERMOSTAT).options.value)).toBe(1);
        expect(activeAlternative(form, tileFormsOf(tileOf({ type: 'thermostat', dataSource: KITCHEN, options: { modes: [{ is: 'heat' }] } })).options.value)).toBe(0);
    });

    it('calls the set point the heating one once there is one for cooling', () => {
        const opened = after(THERMOSTAT, []);
        const withCooling = after(THERMOSTAT, [options(opened, { cooling: {} })]);

        expect(groupOf(opened.forms, 'setpoint').title).toBe('Set point');
        expect(groupOf(withCooling.forms, 'setpoint').title).toBe('Heating set point');
        // Not finished: the tile stays as it was, and it says what is missing.
        expect(withCooling.tile).toBe(opened.tile);
        expect(withCooling.forms.options.problem).toBe('Cooling set point, Data source is not set');
    });

    it('shows the temperature chosen before there is a set point, though the tile does not have it yet', () => {
        const added = after(tileOf({ type: 'thermostat' }), [
            { kind: 'source', name: 'temperature', source: KITCHEN },
            { kind: 'options', value: { temperature: { source: 'temperature' } } },
        ], true);

        expect(added.forms.options.problem).toBe('Set point is not set');
        expect(added.tile.dataSources).toEqual({});
        expect(shownSourcesOf(added.tile, added.forms)).toEqual({ temperature: KITCHEN });

        const finished = [
            { kind: 'source', name: 'setpoint', source: METER },
            { kind: 'options', value: { temperature: { source: 'temperature' }, setpoint: { source: 'setpoint' } } },
        ] as const;
        const done = finished.reduce<Step>((step, action) => tileFormsReducer(step.forms, step.tile, true, action), added);

        expect(done.forms.options.problem).toBeUndefined();
        expect(done.tile.dataSources).toEqual({ temperature: KITCHEN, setpoint: METER });
        expect(shownSourcesOf(done.tile, done.forms)).toBe(done.tile.dataSources);
    });

    it('fills in the one command that fits a set point just chosen, and replaces one its new source does not take', () => {
        const filled = after(THERMOSTAT, [chosenFor('setpoint', [{ name: 'on' }, { name: 'off' }, SEND], 'heat')]);

        expect(filled.tile.options).toMatchObject({ setpoint: { source: 'heat', command: 'send' } });

        const other = tileFormsReducer(filled.forms, filled.tile, false, chosenFor('setpoint', [{ name: 'set_value', argument: { kind: 'number' } }], 'heat'));

        expect(other.tile.options).toMatchObject({ setpoint: { command: 'set_value' } });

        const readOnly = tileFormsReducer(other.forms, other.tile, false, chosenFor('setpoint', [], 'heat'));

        expect(readOnly.tile.options).toMatchObject({ setpoint: { source: 'heat' } });
        expect((readOnly.tile.options as { setpoint: object }).setpoint).not.toHaveProperty('command');
    });

    it('takes the command of the source a value is set through, not of its own (TV-14)', () => {
        const through: TileFormsAction = { kind: 'source', name: 'setpoint-through', source: METER };
        const start = after(THERMOSTAT, [through]);
        const chosen = tileFormsReducer(start.forms, start.tile, false, options(start, { setpoint: { source: 'heat', through: 'setpoint-through' } }));
        const describedThrough = chosenFor('setpoint', [SEND], 'setpoint-through');

        if (describedThrough.kind !== 'described') {
            throw new Error('not a description');
        }

        const filled = tileFormsReducer(chosen.forms, chosen.tile, false, { ...describedThrough, described: { ...describedThrough.described, path: ['setpoint', 'through'] } });

        expect(filled.tile.options).toMatchObject({ setpoint: { source: 'heat', through: 'setpoint-through', command: 'send' } });
        expect(filled.tile.dataSources).toHaveProperty('setpoint-through');

        // Its own source is only read then: that it takes no commands changes nothing.
        const readOnly = tileFormsReducer(filled.forms, filled.tile, false, chosenFor('setpoint', [], 'heat'));

        expect(readOnly.tile.options).toMatchObject({ setpoint: { through: 'setpoint-through', command: 'send' } });
        expect(newSourceName(['mode', 'through'], new Set())).toBe('mode-through');
    });

    it('fills in a mode\'s command and its modes, and keeps modes changed by hand', () => {
        const source: TileFormsAction = { kind: 'source', name: 'mode', source: METER };
        const select = { name: 'select_option', argument: { kind: 'text', values: [{ value: 'heat_cool', label: 'Heat/cool' }, { value: 'heat' }] } } as const;
        const filled = after(THERMOSTAT, [source, chosenFor('mode', [select])]);

        expect(filled.tile.options).toMatchObject({ mode: { source: 'mode', command: 'select_option', modes: [{ is: 'auto', value: 'heat_cool' }, { is: 'heat' }] } });

        const other = tileFormsReducer(filled.forms, filled.tile, false, chosenFor('mode', [SEND]));

        expect(other.tile.options).toMatchObject({ mode: { command: 'send', modes: [{ is: 'auto' }, { is: 'heat' }, { is: 'cool' }, { is: 'off' }] } });

        const byHand = tileFormsReducer(other.forms, other.tile, false, options(other, { mode: { source: 'mode', command: 'send', modes: [{ is: 'heat' }] } }));
        const again = tileFormsReducer(byHand.forms, byHand.tile, false, chosenFor('mode', [select]));

        expect(again.tile.options).toMatchObject({ mode: { command: 'select_option', modes: [{ is: 'heat' }] } });
    });
});

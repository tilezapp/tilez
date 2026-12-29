import type { CommandInfo, CommandValue, Form } from '@tilez/driver-sdk';
import type { SlotNeeds } from '@tilez/model';
import { modeKindOf } from '@tilez/tiles';
import { deepEqual } from '@tilez/util';

// What a thermostat tile's options get by themselves when a data source is chosen for one of its
// values (thermostat-tile.md TV-5, TV-15): the command that sets it, and the modes it takes.

/** The command that changes the mode of a device that is a thermostat (device-roles.md DR-6). */
export const SET_MODE = 'set_mode';

/** The option that names the source a value is set through, where that is another one (TV-14). */
export const THROUGH = 'through';

/** The modes a list starts with where the source names none (TV-5). */
const USUAL_MODES: readonly Record<string, unknown>[] = [{ is: 'auto' }, { is: 'heat' }, { is: 'cool' }, { is: 'off' }];

/** The one command that can set a number, or a text such as a mode; undefined where none can, or more than one. */
export function fittingCommand(commands: readonly CommandInfo[], sets: 'number' | 'text') : CommandInfo | undefined {
    const withArgument = commands.filter((command) => command.argument !== undefined);
    const ofKind = withArgument.filter(({ argument }) => (sets === 'number' ? argument?.kind === 'number' && !argument.values : argument?.kind === 'text' || argument?.values !== undefined));
    // A message to a topic takes a number too, as a text.
    const fitting = ofKind.length > 0 ? ofKind : withArgument;

    return fitting.length === 1 ? fitting[0] : undefined;
}

/** The allowed modes to start with: those the command takes, by what each is, else the usual ones. */
export function startModes(values: readonly CommandValue[] | undefined) : Record<string, unknown>[] {
    if (!values || values.length === 0) {
        return USUAL_MODES.map((mode) => ({ ...mode }));
    }

    return values.map(({ value, label }) => {
        const is = modeKindOf(String(value), []) ?? modeKindOf(label, []) ?? 'other';

        // The value goes without saying where it is the usual word.
        return value === is ? { is } : { is, value };
    });
}

/** What the command beside a slot sets, by what the slot gives: a set point, or a mode. */
export function settingOf(form: Form) : 'number' | 'text' | undefined {
    const slot = form.fields.find((field) => field.schema.slot !== undefined)?.schema.slot as SlotNeeds | undefined;

    return slot && (slot.gives.includes('number') ? 'number' : 'text');
}

/**
 * The command beside a slot for the source just chosen, with a mode's list: filled in where it is
 * empty or not one the source takes; undefined where nothing changes. A command that no longer
 * applies, and has no other in its place, is given as undefined.
 */
export function commandFilledBySource(form: Form, scope: Readonly<Record<string, unknown>>, commands: readonly CommandInfo[] | undefined, filledBefore: Readonly<Record<string, unknown>>) : Record<string, unknown> | undefined {
    const commandField = form.fields.find((field) => field.schema['x-hint'] === 'command-name');
    const sets = settingOf(form);

    if (!commandField || !sets || commands === undefined) {
        return undefined;
    }

    const chosen = scope[commandField.name];

    if (commands.some((command) => command.name === chosen)) {
        return undefined;
    }

    const command = fittingCommand(commands, sets);

    if (command === undefined && chosen === undefined) {
        return undefined;
    }

    const hasOwnModes = Array.isArray(scope.modes) && scope.modes.length > 0 && !deepEqual(scope.modes, filledBefore.modes);
    const takesModes = command !== undefined && form.fields.some((field) => field.name === 'modes') && !hasOwnModes;

    return { [commandField.name]: command?.name, ...(takesModes ? { modes: startModes(command.argument?.values) } : {}) };
}

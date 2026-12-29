import { describe, expect, it } from 'vitest';
import type { CommandInfo } from '@tilez/driver-sdk';
import { fittingCommand, startModes } from '../../src/editing/thermostat_fill.ts';

// What a thermostat tile gets by itself when a data source is chosen (thermostat-tile.md TV-5, TV-15).

const SEND: CommandInfo = { name: 'send', argument: { kind: 'text', isOptional: true } };

describe('the command for a set point or a mode', () => {
    it('is the only one that takes such a value', () => {
        expect(fittingCommand([{ name: 'on' }, { name: 'set_value', argument: { kind: 'number' } }, SEND], 'number')?.name).toBe('set_value');
        expect(fittingCommand([{ name: 'set_value', argument: { kind: 'number' } }, { name: 'select_option', argument: { kind: 'text', values: [{ value: 'heat' }] } }], 'text')?.name).toBe('select_option');
        // A topic takes a number as a message.
        expect(fittingCommand([{ name: 'on' }, { name: 'off' }, SEND], 'number')?.name).toBe('send');
    });

    it('is left to choose where more than one fits, or none', () => {
        const number = { kind: 'number' } as const;

        expect(fittingCommand([{ name: 'set_heating', argument: number }, { name: 'set_cooling', argument: number }], 'number')).toBeUndefined();
        expect(fittingCommand([{ name: 'on' }, { name: 'off' }], 'number')).toBeUndefined();
        expect(fittingCommand([], 'text')).toBeUndefined();
    });
});

describe('the modes a list starts with', () => {
    it('are the command\'s, by what each is', () => {
        expect(startModes([{ value: 'heat_cool' }, { value: 'heat', label: 'Heat' }, { value: 'eco' }, { value: 2, label: 'Cool' }, { value: 'off' }])).toEqual([
            { is: 'auto', value: 'heat_cool' },
            { is: 'heat' },
            { is: 'other', value: 'eco' },
            { is: 'cool', value: 2 },
            { is: 'off' },
        ]);
    });

    it('are the usual ones where the command names none', () => {
        expect(startModes(undefined)).toEqual([{ is: 'auto' }, { is: 'heat' }, { is: 'cool' }, { is: 'off' }]);
    });
});

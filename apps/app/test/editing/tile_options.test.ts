import { describe, expect, it } from 'vitest';
import { commandWith, fitsArgument, missingArgument } from '../../src/editing/tile_options.tsx';

describe('the command a tile keeps with a device just chosen', () => {
    it('is its own where the device takes it', () => {
        expect(commandWith([{ name: 'on' }, { name: 'off' }], 'on')).toBe('on');
    });

    it('is the only one there is where the device does not (an MQTT topic takes no "on")', () => {
        expect(commandWith([{ name: 'send' }], 'on')).toBe('send');
        expect(commandWith([{ name: 'send' }], undefined)).toBe('send');
    });

    it('is left to pick where there are several, or none', () => {
        expect(commandWith([{ name: 'mode' }, { name: 'limitsoc' }], 'on')).toBeUndefined();
        expect(commandWith([], 'on')).toBeUndefined();
    });
});

describe('a value kept for another device\'s command of the same name (TA-11)', () => {
    const number = { name: 'set', argument: { kind: 'number' } } as const;
    const yesOrNo = { name: 'set', argument: { kind: 'text', values: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] } } as const;

    it('fits where the command could take it', () => {
        expect(fitsArgument(number, 8)).toBe(true);
        expect(fitsArgument(yesOrNo, 'true')).toBe(true);
        expect(fitsArgument({ name: 'set', argument: { kind: 'text' } }, 8)).toBe(true);
        expect(fitsArgument(number, undefined)).toBe(true);
    });

    it('does not where it could not', () => {
        expect(fitsArgument(yesOrNo, 8)).toBe(false);
        expect(fitsArgument(number, 'true')).toBe(false);
        expect(fitsArgument({ name: 'on' }, 8)).toBe(false);
    });
});

describe('the value a command still needs (TA-11)', () => {
    it('is named where the command takes one and has none', () => {
        expect(missingArgument({ name: 'set', argument: { kind: 'number' } }, undefined)).toBe('Value is not set');
        expect(missingArgument({ name: 'mode', argument: { kind: 'text', label: 'Mode', values: [{ value: 'now' }] } }, '')).toBe('Mode is not set');
        expect(missingArgument({ name: 'set', argument: { kind: 'number' } }, 0)).toBeUndefined();
    });

    it('is none for a command that takes none, works without, or is not known', () => {
        expect(missingArgument({ name: 'on' }, undefined)).toBeUndefined();
        expect(missingArgument({ name: 'send', argument: { kind: 'text', isOptional: true } }, undefined)).toBeUndefined();
        expect(missingArgument(undefined, undefined)).toBeUndefined();
    });
});

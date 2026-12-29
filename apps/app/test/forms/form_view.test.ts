import { describe, expect, it } from 'vitest';
import { tileSlots } from '@tilez/model';
import { readForm } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { choiceOptions, fitsSlot, isSwitchedOn, onlyFitting } from '../../src/forms/form_view.tsx';

// What the form adds to the SDK's form functions (forms.test.ts there): what fits a tile's slot,
// and every choice shown with what fits first (T-10, the owner's review of E6a).

describe('choices that fit a slot (T-10)', () => {
    const [light] = tileSlots('light');
    const [action] = tileSlots('action');

    it('lets through what gives or leads to what the slot needs', () => {
        expect(fitsSlot({ value: '12', label: 'Hallway', offers: ['record', 'onOff', 'level'] }, light)).toBe(true);
        expect(fitsSlot({ value: 'switch', label: 'switch', gives: { kind: 'onOff' } }, light)).toBe(true);
    });

    it("takes a light whole, by its role, but not a record of any device's values (device-roles.md DR-4)", () => {
        expect(fitsSlot({ value: 'light', label: 'Light', gives: { kind: 'light' } }, light)).toBe(true);
        expect(fitsSlot({ value: '12', label: 'Shade', offers: ['light', 'number'] }, light)).toBe(true);
        expect(fitsSlot({ value: 'light', label: 'Light', gives: { kind: 'record' } }, light)).toBe(false);
    });

    it('leaves out what does not', () => {
        expect(fitsSlot({ value: '4', label: 'Thermometer', offers: ['record', 'number'] }, light)).toBe(false);
        expect(fitsSlot({ value: 'temperature', label: 'temperature', gives: { kind: 'number', unit: '°C' } }, light)).toBe(false);
    });

    it('lets through what cannot be judged, and everything for a slot that sends commands', () => {
        expect(fitsSlot({ value: 'x', label: 'x' }, light)).toBe(true);
        expect(fitsSlot({ value: '4', label: 'Thermometer', offers: ['record', 'number'] }, action)).toBe(true);
    });
});

describe('every choice shown', () => {
    const [light] = tileSlots('light');
    const lamp = { value: '7', label: 'Lamp', offers: ['onOff' as const] };
    const thermometer = { value: '4', label: 'Thermometer', offers: ['number' as const] };

    it('puts what fits first, in sections, when some do not fit', () => {
        expect(choiceOptions([thermometer, lamp], light).map((option) => `${option.section}: ${option.label}`)).toEqual(['Fits this tile: Lamp', 'Other: Thermometer']);
    });

    it('keeps one list, in the driver\'s order, when all fit or none does', () => {
        expect(choiceOptions([lamp, { ...lamp, value: '8' }], light).map((option) => option.section)).toEqual([undefined, undefined]);
        expect(choiceOptions([thermometer], light).map((option) => option.section)).toEqual([undefined]);
    });
});

describe('the one value that fits (T-13)', () => {
    const [image] = tileSlots('image');
    const [value] = tileSlots('value');
    const snapshot = { value: 'snapshot', label: 'Snapshot', gives: { kind: 'image' as const } };

    it('is the only choice that gives what the slot needs', () => {
        expect(onlyFitting([{ value: 'refresh', label: 'Refreshed', gives: { kind: 'text' } }, snapshot], image)).toBe(snapshot);
    });

    it('is none where two fit, or the one that fits leads further', () => {
        const temperature = { value: 'temperature', label: 'Temperature', gives: { kind: 'number' as const, unit: '°C' } };
        expect(onlyFitting([temperature, { value: 'humidity', label: 'Humidity', gives: { kind: 'number' as const, unit: '%' } }], value)).toBeUndefined();
        expect(onlyFitting([{ value: '4', label: 'Camera', offers: ['image' as const] }], image)).toBeUndefined();
    });

    it('leaves out choices that say nothing of what they give (the owner, 2026-10-30)', () => {
        // A Home Assistant camera: its live video, and attributes with no value now.
        const [video] = tileSlots('video').filter((slot) => slot.gives.includes('video'));
        const live = { value: 'stream', label: 'Live video', gives: { kind: 'video' as const } };
        const empty = ['width', 'height', 'fps', 'bitrate'].map((name) => ({ value: name, label: name, detail: 'no value now' }));

        expect(onlyFitting([live, ...empty], video)).toBe(live);
        expect(onlyFitting([snapshot, { value: 'x', label: 'x' }], image)).toBe(snapshot);
        // Nothing that says it fits: nothing chosen.
        expect(onlyFitting(empty, video)).toBeUndefined();
    });

    it('is none for a slot that sends commands, needing nothing it gives', () => {
        const [action] = tileSlots('action');
        expect(onlyFitting([{ value: 'push', label: 'Push', gives: { kind: 'number' as const } }], action)).toBeUndefined();
    });
});

describe('a switch left out', () => {
    it('shows what leaving it out does: a radar\'s Smooth is on until it is switched off', () => {
        const smooth = readForm(BUILT_IN_MANIFESTS['casa-radar'].sourceSchema).fields.find((field) => field.name === 'smooth')!;

        expect(isSwitchedOn(smooth, undefined)).toBe(true);
        expect(isSwitchedOn(smooth, false)).toBe(false);
        expect(isSwitchedOn({ ...smooth, defaultValue: undefined }, undefined)).toBe(false);
    });
});

import { describe, expect, it } from 'vitest';
import { isSwitchedOn, switchedReadings } from '../../src/values/on_off.ts';

describe('on and off of a light or switch (legacy LightTile.cs)', () => {
    it('reads on and off from a device, a text, a boolean or a level, and nothing from anything else', () => {
        expect(isSwitchedOn([{ value: { switch: 'on', level: 80 } }])).toBe(true);
        expect(isSwitchedOn([{ value: { switch: 'off', level: 80 } }])).toBe(false);
        expect(isSwitchedOn([{ value: 'on' }])).toBe(true);
        expect(isSwitchedOn([{ value: false }])).toBe(false);
        expect(isSwitchedOn([{ value: 0 }])).toBe(false);
        expect(isSwitchedOn([{ value: 35 }])).toBe(true);
        // The last reading counts, as for the other tiles.
        expect(isSwitchedOn([{ value: 'on' }, { value: 'off' }])).toBe(false);

        expect(isSwitchedOn(undefined)).toBeNull();
        expect(isSwitchedOn(null)).toBeNull();
        expect(isSwitchedOn([])).toBeNull();
        expect(isSwitchedOn([{ value: { level: 80 } }])).toBeNull();
        expect(isSwitchedOn([{ value: 'dimmed' }])).toBeNull();
    });

    it('switches the last reading in its own form, for the optimistic value', () => {
        expect(switchedReadings([{ value: { switch: 'off', level: 80 }, time: 5 }], true)).toEqual([{ value: { switch: 'on', level: 80 }, time: 5 }]);
        expect(switchedReadings([{ value: 'on' }], false)).toEqual([{ value: 'off' }]);
        expect(switchedReadings([{ value: false }], true)).toEqual([{ value: true }]);
        expect(switchedReadings([{ value: 35 }], false)).toEqual([{ value: 0 }]);
        expect(switchedReadings([{ value: 0 }], true)).toEqual([{ value: 100 }]);
        expect(switchedReadings(undefined, true)).toEqual([{ value: 'on' }]);

        // What it switched to reads back as the new state.
        expect(isSwitchedOn(switchedReadings([{ value: { switch: 'off' } }], true))).toBe(true);
    });
});

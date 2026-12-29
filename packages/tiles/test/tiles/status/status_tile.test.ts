import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import { isSameValue, modeChoices, stateOf, statusTileContent, statusTileElements, valueText, type StatusTile } from '../../../src/tiles/status/status_tile.ts';
import { TILE_FONT } from '../../../src/view/theme.ts';

// The status tile (docs/specs/status-tile.md, issue #17).

function statusTile(options: Record<string, unknown>) : StatusTile {
    return TileSchema.parse({ type: 'status', label: 'MODE', layout: { x: 1, y: 1, width: 4, height: 4 }, options }) as StatusTile;
}

/** EVCC's charge mode, as the spec's example. */
const charger = statusTile({
    command: 'mode',
    states: [
        { value: 'off', text: 'Off', icon: 'power-off', color: '#808080' },
        { value: 'now', text: 'Fast', icon: 'bolt', color: '#ffcc00' },
        { value: 'minpv', text: 'Min + Solar', icon: 'solar-panel', color: '#9acd32', style: { background: '#203020' } },
        { value: 'pv', text: 'Solar', icon: 'sun', color: '#32cd32', send: 'pv' },
    ],
});

describe('status tile: which state (ST-2, ST-3)', () => {
    it('matches a text without regard to case or spaces, a number as a number, and on and off as texts', () => {
        expect(isSameValue('heat', ' Heat ')).toBe(true);
        expect(isSameValue('heat', 'cool')).toBe(false);
        expect(isSameValue(3, '3.0')).toBe(true);
        expect(isSameValue('1', 1)).toBe(true);
        expect(isSameValue(true, 'true')).toBe(true);
        expect(isSameValue('false', false)).toBe(true);
        expect(isSameValue('off', null)).toBe(false);
    });

    it('takes the first state that matches: by value, by condition on a number, or the one for every other value', () => {
        const washer = statusTile({
            states: [
                { value: 'error', text: 'Error' },
                { when: 'value > 5', text: 'Running' },
                { text: 'Done' },
            ],
        }).options.states;

        expect(stateOf(washer, 'ERROR')?.text).toBe('Error');
        expect(stateOf(washer, 120)?.text).toBe('Running');
        expect(stateOf(washer, '120')?.text).toBe('Running');
        expect(stateOf(washer, 2)?.text).toBe('Done');
        expect(stateOf(washer, 'idle')?.text).toBe('Done');
        expect(stateOf(washer, null)).toBeUndefined();
    });

    it('shows the value as it is where no state names it, a number in the tile\'s format, and - before a reading', () => {
        expect(valueText('standby', '0.##', 'en')).toBe('standby');
        expect(valueText(12.345, '0.##', 'en')).toBe('12.35');
        expect(valueText(null, '0.##', 'en')).toBe('-');
        expect(statusTileContent(charger, 'smart', 'en', '#ffffff')).toMatchObject({ text: 'smart', icon: undefined, color: '#ffffff', style: undefined });
    });
});

describe('status tile: what it shows (ST-4)', () => {
    it('shows the state\'s text, icon, color and tile style', () => {
        expect(statusTileContent(charger, 'minpv', 'en')).toEqual({ text: 'Min + Solar', icon: 'solar-panel', color: '#9acd32', style: { background: '#203020' }, show: 'both' });
        // The text left out: the value itself.
        expect(statusTileContent(statusTile({ states: [{ value: 'heat', icon: 'fire' }] }), 'heat', 'en').text).toBe('heat');
    });

    it('draws the icon above the text, the text alone without an icon, and what `show` asks for', () => {
        const icon = { iconName: 'bolt', icon: [448, 512, [], '', 'M0 0'] as [number, number, unknown, string, string] };
        const both = statusTileContent(charger, 'now', 'en');

        expect(statusTileElements(both, icon, TILE_FONT)).toHaveLength(2);
        expect(statusTileElements(both, undefined, TILE_FONT)).toHaveLength(1);
        expect(statusTileElements({ ...both, show: 'icon' }, icon, TILE_FONT)).toHaveLength(1);
        expect(statusTileElements({ ...both, show: 'text' }, icon, TILE_FONT)).toHaveLength(1);
        // Asked for the icon alone but it has none: its text, rather than nothing.
        expect(statusTileElements({ ...both, show: 'icon', icon: undefined }, undefined, TILE_FONT)).toHaveLength(1);
    });
});

describe('status tile: a device read whole', () => {
    it('shows a light by on or off, and a thermostat by its mode, else what it does (the Mac’s Hue check)', () => {
        const onOff = statusTile({ states: [{ value: 'on', text: 'Lit' }] });

        expect(statusTileContent(onOff, { switch: 'on', level: 80, colorMode: 'CT', colorTemperature: 2725 }, 'en').text).toBe('Lit');
        expect(statusTileContent(onOff, { switch: 'off', level: 0 }, 'en').text).toBe('off');
        expect(statusTileContent(onOff, { temperature: 20.5, setpoint: 21, mode: 'heat', state: 'heating' }, 'en').text).toBe('heat');
        expect(statusTileContent(onOff, { temperature: 20.5, setpoint: 21, state: 'idle' }, 'en').text).toBe('idle');
    });

    it('shows nothing for another record or a list, not "[object Object]"', () => {
        const any = statusTile({ states: [] });

        expect(statusTileContent(any, { co2: 640, pm25: 3 }, 'en').text).toBe('-');
        expect(statusTileContent(any, [1, 2], 'en').text).toBe('-');
    });
});

describe('status tile: a mode (ST-5)', () => {
    it('offers the states with a value, sending each its value or its own `send`', () => {
        const withCatchAll = statusTile({ command: 'setThermostatMode', states: [{ value: 'heat', text: 'Heat' }, { value: 'off' }, { text: 'Other' }] });

        expect(modeChoices(withCatchAll)).toEqual([
            { value: 'heat', send: 'heat', text: 'Heat', icon: undefined, color: undefined },
            { value: 'off', send: 'off', text: 'off', icon: undefined, color: undefined },
        ]);
        expect(modeChoices(statusTile({ command: 'phases', states: [{ value: 'auto', send: 0 }] }))[0]).toMatchObject({ value: 'auto', send: 0 });
        expect(modeChoices(charger).map((choice) => choice.text)).toEqual(['Off', 'Fast', 'Min + Solar', 'Solar']);
    });

    it('is a status only without a command, and takes defaults for the rest', () => {
        const plain = statusTile({});

        expect(plain.options).toMatchObject({ source: 'primary', states: [], show: 'both', numberFormat: '0.##' });
        expect(plain.options.command).toBeUndefined();
    });
});

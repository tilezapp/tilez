import { describe, expect, it } from 'vitest';
import { kelvinToHex } from '@tilez/util';
import { changedReadings, chipFits, hasControls, levelChipOf, lightColor, lightCommand, lightState, lightTileElements, lightTileStyle, LIGHT_OFF_COLOR, LIGHT_ON_COLOR, SWATCHES, swatchChange, type LightTile } from '../../../src/tiles/light/light_tile.ts';

// The light tile's dimming and color (docs/specs/light-tile.md, issue #36).

const reading = (value: unknown) : { value: unknown }[] => [{ value }];

describe('light tile: what it reads (LT-1, LT-2)', () => {
    it('reads a whole light: on, level, white tone and color, and what it can do', () => {
        const state = lightState(reading({ switch: 'on', level: 60, colorTemperature: 3000, color: '#FF8000', colorMode: 'rgb' }));

        expect(state).toEqual({ on: true, level: 60, color: '#ff8000', colorTemperature: 3000, mode: 'RGB', canDim: true, canWhite: true, canColor: true });
        expect(hasControls(state)).toBe(true);
    });

    it("works out Hubitat's color from its hue and saturation (0–100 each)", () => {
        expect(lightState(reading({ switch: 'on', hue: 0, saturation: 100, level: '40' })).color).toBe('#ff0000');
        expect(lightState(reading({ switch: 'on', hue: '66.7', saturation: '50' })).color).toBe('#8080ff');
        expect(lightState(reading({ switch: 'off', level: '40' })).level).toBe(40);
    });

    it('reads a light that only switches, and a level alone', () => {
        expect(lightState(reading({ switch: 'off' }))).toMatchObject({ on: false, canDim: false, canWhite: false, canColor: false });
        expect(hasControls(lightState(reading('on')))).toBe(false);
        expect(lightState(reading(true)).on).toBe(true);
        expect(lightState(reading(35))).toMatchObject({ on: true, level: 35, canDim: true });
        expect(lightState(reading(0)).on).toBe(false);
        expect(lightState(undefined).on).toBeNull();
    });
});

describe('light tile: how it looks (LT-6)', () => {
    it("shows the light's color, or the white of its tone, or yellow", () => {
        expect(lightColor(lightState(reading({ switch: 'on', color: '#00ff00', colorTemperature: 2700, colorMode: 'RGB' })))).toBe('#00ff00');
        expect(lightColor(lightState(reading({ switch: 'on', color: '#00ff00', colorTemperature: 2700, colorMode: 'CT' })))).toBe(kelvinToHex(2700));
        expect(lightColor(lightState(reading({ switch: 'on', colorTemperature: 4000 })))).toBe(kelvinToHex(4000));
        expect(lightColor(lightState(reading({ switch: 'on', level: 50 })))).toBe(LIGHT_ON_COLOR);
    });

    it('says the level in a chip tinted in its color, Off in gray, and none for a light that only switches or is not known (LT-10)', () => {
        const on = lightState(reading({ switch: 'on', level: 60, colorTemperature: 2700, colorMode: 'CT' }));
        expect(levelChipOf(on)).toEqual({ text: '60%', tint: kelvinToHex(2700) });
        expect(levelChipOf(lightState(reading({ switch: 'off', level: 60 })))).toEqual({ text: 'Off', tint: undefined });
        expect(levelChipOf(lightState(reading({ switch: 'on', color: '#00ff00', colorMode: 'RGB' })))).toEqual({ text: 'On', tint: '#00ff00' });
        expect(levelChipOf(lightState(reading({ switch: 'on' })))).toBeUndefined();
        expect(levelChipOf(lightState(reading({ level: 60 })))).toBeUndefined();
        // The icon leaves the chip its room, or fills the tile without one.
        expect(lightTileElements(on, undefined)).toHaveLength(1);
        expect(lightTileElements(lightState(reading({ switch: 'on' })), undefined)).toHaveLength(1);
        expect(LIGHT_OFF_COLOR).toBe('#808080');
    });

    it('shows the chip only where it fits whole under the icon; a smaller tile has none, and its icon takes the room (issue #47)', () => {
        // At its least: 32 pixels, under the icon's 72 %: from about 115 pixels high.
        expect(chipFits(100, 100)).toBe(false);
        expect(chipFits(300, 110)).toBe(false);
        expect(chipFits(120, 120)).toBe(true);
        expect(chipFits(60, 200)).toBe(true);
        // Its text grows with the tile, and the room under the icon faster.
        expect(chipFits(400, 400)).toBe(true);
        // Nor where it is too narrow for "100% ›": a phone's 1-column tile (seen in Chrome, 26 pixels wide).
        expect(chipFits(26, 192)).toBe(false);
        expect(chipFits(55, 192)).toBe(false);
        expect(chipFits(120, 244)).toBe(true);

        const on = lightState(reading({ switch: 'on', level: 60 }));
        const [withChip] = lightTileElements(on, undefined, undefined, true);
        const [withoutChip] = lightTileElements(on, undefined, undefined, false);
        expect(withChip?.constraints).toMatchObject({ h: 'parent.height*0.62' });
        expect(withoutChip?.constraints).not.toMatchObject({ h: 'parent.height*0.62' });
    });
});

describe('light tile: what the card sends (LT-4, LT-11, LT-12)', () => {
    it('sends the same commands for every driver', () => {
        expect(lightCommand({ on: true })).toEqual({ command: 'on' });
        expect(lightCommand({ on: false })).toEqual({ command: 'off' });
        expect(lightCommand({ level: 42.6 })).toEqual({ command: 'setLevel', argument: 43 });
        expect(lightCommand({ colorTemperature: 3000.4 })).toEqual({ command: 'setColorTemperature', argument: 3000 });
        expect(lightCommand({ color: '#ff0000' })).toEqual({ command: 'setColor', argument: '#ff0000' });
    });

    it('shows a change at once, a level or color switching the light on', () => {
        const off = reading({ switch: 'off', level: 60, colorTemperature: 2700, colorMode: 'CT' });

        expect(changedReadings(off, { level: 30 })[0]!.value).toMatchObject({ switch: 'on', level: 30 });
        expect(changedReadings(off, { color: '#0000ff' })[0]!.value).toMatchObject({ switch: 'on', color: '#0000ff', colorMode: 'RGB' });
        expect(changedReadings(off, { colorTemperature: 5000 })[0]!.value).toMatchObject({ switch: 'on', colorTemperature: 5000, colorMode: 'CT' });
        expect(changedReadings(off, { on: true })[0]!.value).toMatchObject({ switch: 'on', level: 60 });
        expect(changedReadings(reading(40), { level: 75 })[0]!.value).toBe(75);
        expect(changedReadings(reading(0), { on: true })[0]!.value).toBe(100);
        expect(changedReadings(reading('on'), { on: false })[0]!.value).toBe('off');
    });

    it('makes the white swatches white tones where the light has them, colors elsewhere', () => {
        const warm = SWATCHES[0]!;
        expect(swatchChange(warm, lightState(reading({ switch: 'on', colorTemperature: 3000, color: '#ff0000' })))).toEqual({ colorTemperature: 2700 });
        expect(swatchChange(warm, lightState(reading({ switch: 'on', color: '#ff0000' })))).toEqual({ color: warm.color });
        expect(SWATCHES).toHaveLength(8);
    });
});

describe("the light tile's style when on and off (tile-layout.md TL-5)", () => {
    const tile = (options: Record<string, unknown>) : LightTile => ({ id: 'l', type: 'light', layout: { x: 1, y: 1, width: 1, height: 1 }, options: { icon: 'lightbulb', ...options } }) as unknown as LightTile;

    it("gives its style when on while on, the light's color for a background of light, and its style when off otherwise", () => {
        const lit = tile({ onStyle: { background: 'light', radius: 20 }, offStyle: { background: '#1f3b7a' } });

        expect(lightTileStyle(lit, lightState(reading({ switch: 'on', color: '#ff8000', colorMode: 'rgb' })))).toEqual({ background: '#ff8000', radius: 20 });
        expect(lightTileStyle(lit, lightState(reading({ switch: 'on' })))?.background).toBe(LIGHT_ON_COLOR);
        expect(lightTileStyle(lit, lightState(reading({ switch: 'off' })))).toEqual({ background: '#1f3b7a' });
        expect(lightTileStyle(lit, lightState(undefined))).toEqual({ background: '#1f3b7a' });
        expect(lightTileStyle(tile({}), lightState(reading('on')))).toBeUndefined();
    });
});

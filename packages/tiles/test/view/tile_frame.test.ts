import { describe, expect, it } from 'vitest';
import { ICON_POSITIONS } from '@tilez/model';
import { boxOf, shadowOf, tileIconPlace } from '../../src/view/tile_frame.tsx';
import { DEFAULT_TILE_STYLE, tileStyleOf } from '../../src/view/tile_style.ts';

// The tile's icon (dashboard-editor spec §5.9, TS-10 to TS-13, issue #21).

describe('tile icon', () => {
    it('is 30 pixels at the top right by default, the tile\'s padding from its edges', () => {
        expect(tileIconPlace(DEFAULT_TILE_STYLE)).toEqual({ vertical: 'top', horizontal: 'right', inset: 5, size: 30, glyph: 30, background: undefined, radius: 0 });
    });

    it('goes in a corner or the middle of the top or bottom edge', () => {
        const places = ICON_POSITIONS.map((iconPosition) => tileIconPlace(tileStyleOf(undefined, { iconPosition })));

        expect(places.map(({ vertical, horizontal }) => `${vertical} ${horizontal}`)).toEqual(['top left', 'top center', 'top right', 'bottom left', 'bottom center', 'bottom right']);
    });

    it('has its margin as room beyond the tile\'s padding (TS-13)', () => {
        expect(tileIconPlace(tileStyleOf({ padding: 8 }, { iconMargin: 6 })).inset).toBe(14);
    });

    it('in a background, is smaller than the size, which is the background\'s; a radius of half the size or more is a circle', () => {
        const place = tileIconPlace(tileStyleOf({ iconBackground: '#2a6df4', iconSize: 40 }, { iconRadius: 25 }));

        expect(place).toMatchObject({ size: 40, glyph: 24, background: '#2a6df4', radius: 20 });
        expect(tileIconPlace(tileStyleOf(undefined, { iconBackground: 'none' })).glyph).toBe(30);
    });

    it('has the title\'s color unless it has one of its own, the dashboard\'s or the tile\'s', () => {
        expect(tileStyleOf(undefined, { title: '#ff0000' }).iconColor).toBeUndefined();
        expect(tileStyleOf({ iconColor: '#00ff00' }, { title: '#ff0000' }).iconColor).toBe('#00ff00');
        expect(tileStyleOf({ iconColor: '#00ff00' }, { iconColor: '#0000ff' }).iconColor).toBe('#0000ff');
    });
});

describe('tile shadow (dashboard-editor spec §5.11, DS-5, issue #35)', () => {
    it("is off by default, and the owner's when switched on: black at 0x30, straight below, 2 pixels of blur", () => {
        expect(shadowOf(DEFAULT_TILE_STYLE)).toBeUndefined();
        expect(shadowOf(tileStyleOf({ shadow: true }, undefined))).toBe('0px 0px 2px rgba(0, 0, 0, 0.188)');
        expect(shadowOf(tileStyleOf({ shadow: true }, { shadowX: -3, shadowY: 4, shadowBlur: 6, shadowColor: '#ff0000' }))).toBe('-3px 4px 6px #ff0000');
    });

    it('is switched off by a tile where the dashboard has one', () => {
        expect(shadowOf(tileStyleOf({ shadow: true }, { shadow: false }))).toBeUndefined();
    });
});

describe('tile box switched off (dashboard-editor spec §5.11, DS-8)', () => {
    const styled = tileStyleOf({ shadow: true }, { background: '#203040', border: '#ff0000', borderWidth: 3 });

    it('shows the background, border and shadow as set while it is on', () => {
        expect(boxOf(styled)).toEqual({ background: '#203040', border: '3px solid #ff0000', boxShadow: '0px 0px 2px rgba(0, 0, 0, 0.188)' });
    });

    it("hides all three when off, keeping the border's width so the content stays put, and the properties as they are", () => {
        const off = tileStyleOf({ shadow: true }, { background: '#203040', border: '#ff0000', borderWidth: 3, showBackground: false });

        expect(boxOf(off)).toEqual({ background: 'transparent', border: '3px solid transparent', boxShadow: undefined });
        expect(off).toMatchObject({ background: '#203040', border: '#ff0000', shadow: true });
    });

    it("still flashes a tap's highlight, and takes the dashboard's switch unless the tile sets its own", () => {
        const off = tileStyleOf({ showBackground: false }, undefined);

        expect(boxOf(off, '#ffffff').background).toBe('#ffffff');
        expect(boxOf(off).background).toBe('transparent');
        expect(boxOf(tileStyleOf({ showBackground: false }, { showBackground: true })).background).toBe('#151515');
    });
});

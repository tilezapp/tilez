import { describe, expect, it } from 'vitest';
import { hexToHsv, hexToRgb, hsvToHex, kelvinToHex, rgbToHex } from '../src/color.ts';

describe('colors', () => {
    it('reads and writes #rrggbb', () => {
        expect(hexToRgb('#FF8000')).toEqual({ r: 255, g: 128, b: 0 });
        expect(hexToRgb('ff8000')).toBeUndefined();
        expect(hexToRgb('#fff')).toBeUndefined();
        expect(rgbToHex({ r: 255, g: 128.4, b: -3 })).toBe('#ff8000');
    });

    it('turns hue and saturation into a color and back', () => {
        expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe('#ff0000');
        expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe('#00ff00');
        expect(hsvToHex({ h: 240, s: 0.5, v: 1 })).toBe('#8080ff');
        expect(hsvToHex({ h: 360, s: 0, v: 1 })).toBe('#ffffff');
        const orange = hexToHsv('#ff8000')!;
        expect(orange.h).toBeCloseTo(30.1, 1);
        expect(orange.s).toBe(1);
        expect(orange.v).toBe(1);
        expect(hexToHsv('#800080')).toEqual({ h: 300, s: 1, v: 128 / 255 });
        expect(hexToHsv('nope')).toBeUndefined();
    });

    it('gives white its tone: warm at 2700 K, neutral near 6500 K, cool above', () => {
        const warm = hexToRgb(kelvinToHex(2700))!;
        const neutral = hexToRgb(kelvinToHex(6500))!;
        const cool = hexToRgb(kelvinToHex(10000))!;
        expect(warm.r).toBe(255);
        expect(warm.b).toBeLessThan(warm.g);
        expect(neutral.r).toBe(255);
        expect(neutral.b).toBeGreaterThan(240);
        expect(cool.b).toBe(255);
        expect(cool.r).toBeLessThan(cool.b);
    });
});

import { describe, expect, it } from 'vitest';
import { hueGradient, namedGradient, sampleColors } from '../../src/elements/color_gradient.ts';
import { drawGauge, gaugeAngle, gaugeGeometry, sweepColors } from '../../src/elements/gauge.ts';
import { formatNumber } from '@tilez/util';

describe('gaugeGeometry', () => {
    it('fits the dial to the height when the box is wide', () => {
        const geometry = gaugeGeometry(400, 170.71);

        // height = radius · (1 + sin 45°)
        expect(geometry.radius).toBeCloseTo(100, 2);
        expect(geometry.bounds.left).toBeCloseTo(100, 2);
        expect(geometry.bounds.width).toBeCloseTo(200, 2);
        expect(geometry.bounds.top).toBeCloseTo(0, 2);
        expect(geometry.bounds.height).toBeCloseTo(170.71, 2);
    });

    it('fits the dial to the width when the box is tall, centered vertically', () => {
        const geometry = gaugeGeometry(200, 400);
        const dialHeight = 100 * (1 + Math.SQRT1_2);

        expect(geometry.radius).toBe(100);
        expect(geometry.bounds.top).toBeCloseTo((400 - dialHeight) / 2, 6);
        // The arc center lies one radius below the top of the dial.
        expect(geometry.centerY - geometry.radius).toBeCloseTo(geometry.bounds.top, 6);
    });

    it('runs from 135° to 405°', () => {
        expect(gaugeAngle(0)).toBeCloseTo((135 * Math.PI) / 180, 9);
        expect(gaugeAngle(1)).toBeCloseTo((405 * Math.PI) / 180, 9);
    });
});

describe("the dial's unfilled part", () => {
    /** The color of each stroke the dial draws, without a value: its ticks, then its track. */
    function strokesOf(track: string | undefined) : string[] {
        const strokes: string[] = [];
        const ctx = {
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            arc() {},
            stroke() {
                strokes.push(ctx.strokeStyle);
            },
            strokeStyle: '',
            lineWidth: 0,
            lineCap: 'butt',
        };
        drawGauge(ctx as unknown as CanvasRenderingContext2D, { left: 0, top: 0, width: 200, height: 200 }, { value: null, min: 0, max: 10, colors: ['#ff0000', '#00ff00'], track });

        return strokes;
    }

    it('is the legacy dim track when left out, the color set, or not drawn for none', () => {
        const ticks = strokesOf('none').length;

        expect(strokesOf(undefined)).toHaveLength(ticks + 1);
        expect(strokesOf(undefined).at(-1)).toBe('rgba(255, 255, 255, 0.196)');
        expect(strokesOf('#223333').at(-1)).toBe('#223333');
    });
});

describe('color gradients', () => {
    it('makes hue gradients without the end hue', () => {
        expect(hueGradient(0, 120, 4)).toEqual(['hsl(0, 100%, 50%)', 'hsl(30, 100%, 50%)', 'hsl(60, 100%, 50%)', 'hsl(90, 100%, 50%)']);
    });

    it('knows the legacy names', () => {
        expect(namedGradient('red-green')).toHaveLength(256);
        expect(namedGradient('red-yellow-green')[128]).toBe('hsl(120, 100%, 50%)');
        expect(() => namedGradient('pink')).toThrow(/unknown color range/);
    });

    it('samples evenly', () => {
        expect(sampleColors(['a', 'b', 'c', 'd'], 2)).toEqual(['a', 'c']);
    });

    it('starts the value arc colors at 135° with the first color', () => {
        const colors = sweepColors(namedGradient('red-green'));

        expect(colors).toHaveLength(360);
        expect(colors[135]).toBe('hsl(0, 100%, 50%)');
        expect(colors[44]).not.toBe('hsl(0, 100%, 50%)');
    });
});

describe('formatNumber', () => {
    it('follows the .NET custom formats the dashboards use', () => {
        expect(formatNumber(63.4, '0', 'nl-BE')).toBe('63');
        expect(formatNumber(26.44, '0.0', 'nl-BE')).toBe('26,4');
        expect(formatNumber(0, '0.00', 'nl-BE')).toBe('0,00');
        expect(formatNumber(231.3, '0.0', 'en-US')).toBe('231.3');
        expect(formatNumber(1.5, '0.##', 'en-US')).toBe('1.5');
        expect(formatNumber(12345.6, '#,##0', 'en-US')).toBe('12,346');
    });
});

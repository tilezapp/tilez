import { describe, expect, it } from 'vitest';
import { GAUGE_STYLES, type GaugeStyle } from '@tilez/model';
import { drawStyledGauge, positionOf, scaleColor, scaleMarks, thresholdColor, type StyledGauge } from '../../src/elements/gauge_styles.ts';
import { gaugeLookOf, thresholdSteps } from '../../src/tiles/value/value_tile.ts';

// The gauge's styles (docs/specs/gauge-styles.md), drawn on a context that records what is drawn.

/** A 2D context that does nothing but record the texts drawn, where (their baseline) and how large, and the filled rectangles, and count the rest. */
function recordingContext() : { ctx: CanvasRenderingContext2D; texts: string[]; rects: { top: number; height: number }[]; baselines: Map<string, number>; sizes: Map<string, number>; calls: Map<string, number> } {
    const texts: string[] = [];
    const rects: { top: number; height: number }[] = [];
    const baselines = new Map<string, number>();
    const sizes = new Map<string, number>();
    const calls = new Map<string, number>();
    // The vertical translation, through save and restore, as drawText moves to its box.
    const offsets: number[] = [0];
    let size = 10;
    const gradient = { addColorStop: () => undefined };
    const state: Record<string, unknown> = {};
    const target = {
        set font(value: string) {
            size = Number(/(\d+(?:\.\d+)?)px/.exec(value)?.[1] ?? 10);
        },
        get font() : string {
            return `${size}px test`;
        },
        measureText: (text: string) => ({ actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.length * 0.5 * size, actualBoundingBoxAscent: 0.7 * size, actualBoundingBoxDescent: 0.1 * size, fontBoundingBoxDescent: 0.3 * size, width: text.length * 0.5 * size }),
        fillText: (text: string, _x: number, y: number) => {
            texts.push(text);
            baselines.set(text, offsets.at(-1)! + y);
            sizes.set(text, size);
        },
        fillRect: (_x: number, y: number, _width: number, height: number) => {
            rects.push({ top: offsets.at(-1)! + y, height });
            calls.set('fillRect', (calls.get('fillRect') ?? 0) + 1);
        },
        save: () => {
            offsets.push(offsets.at(-1)!);
        },
        restore: () => {
            if (offsets.length > 1) {
                offsets.pop();
            }
        },
        translate: (_x: number, y: number) => {
            offsets[offsets.length - 1]! += y;
        },
        createLinearGradient: () => gradient,
        createConicGradient: () => gradient,
        getTransform: () => ({ a: 1 }),
    };
    const ctx = new Proxy(target, {
        get(object, name: string) {
            if (name in object) {
                return (object as Record<string, unknown>)[name];
            }
            if (name in state) {
                return state[name];
            }

            return (..._args: unknown[]) => {
                calls.set(name, (calls.get(name) ?? 0) + 1);
            };
        },
        set(object, name: string, value: unknown) {
            if (name === 'font') {
                object.font = value as string;
            } else {
                state[name] = value;
            }

            return true;
        },
    });

    return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, rects, baselines, sizes, calls };
}

const BOX = { left: 0, top: 0, width: 300, height: 200 };

function gauge(style: Exclude<GaugeStyle, 'ticks'>, overrides: Partial<StyledGauge> = {}) : StyledGauge {
    return {
        style,
        readings: [
            { value: 22.4, min: 10, max: 30 },
            { value: 21.5, min: 10, max: 30, color: '#cccccc', text: '21.5 set' },
        ],
        hasSecond: true,
        marksSecond: true,
        numberText: '22.4',
        unitText: '°C',
        unitScale: 1,
        color: '#ffffff',
        iconColor: '#ffffff',
        colors: ['#0000ff', '#ffff00', '#ff0000'],
        thresholds: [],
        coloring: 'gradient',
        look: {},
        font: { family: 'test', metrics: { capHeight: 0.692, descent: 0.388 } },
        ...overrides,
    };
}

const STYLES = GAUGE_STYLES.filter((style): style is Exclude<GaugeStyle, 'ticks'> => style !== 'ticks');

describe('gauge styles: drawing', () => {
    it('are 16, ticks (the legacy dial) and 15 drawn here', () => {
        expect(GAUGE_STYLES).toHaveLength(16);
        expect(STYLES).toHaveLength(15);
    });

    it.each(STYLES)('%s draws its number, its unit, and the second value as a number (the owner)', (style) => {
        const { ctx, texts, calls } = recordingContext();
        drawStyledGauge(ctx, BOX, gauge(style));

        expect(texts).toContain('22.4');
        expect(texts).toContain('°C');
        expect(texts).toContain('21.5 set');
        expect((calls.get('stroke') ?? 0) + (calls.get('fill') ?? 0) + (calls.get('fillRect') ?? 0)).toBeGreaterThan(0);
    });

    it.each(STYLES)('%s takes no value, values beyond the scale, an empty scale, an upright bar and no room without failing', (style) => {
        const { ctx } = recordingContext();
        const draw = (overrides: Partial<StyledGauge>, box = BOX) : void => drawStyledGauge(ctx, box, gauge(style, overrides));

        expect(() => {
            draw({ readings: [{ value: null, min: 10, max: 30 }], hasSecond: false, numberText: '-' });
            draw({ readings: [{ value: 99, min: 10, max: 30 }, { value: -5, min: 10, max: 30, text: 'low' }] });
            draw({ readings: [{ value: 5, min: 5, max: 5 }] });
            draw({ look: { vertical: true, roundEnds: false, numbers: false, steps: 3, sweep: 360, thickness: 40 } });
            draw({ coloring: 'threshold', thresholds: [{ from: 25, color: '#ff0000' }, { from: 10, color: '#00ff00' }], track: 'none' });
            draw({}, { left: 0, top: 0, width: 0, height: 0 });
            draw({}, { left: 0, top: 0, width: 12, height: 8 });
        }).not.toThrow();
    });

    // On an iPad in portrait, the scale's numbers left a thermostat's set point a few pixels (the Mac, 2026-12-29).
    it.each(['bar', 'cells', 'minimal'] as const)('%s keeps the second value readable on a narrow, tall tile', (style) => {
        const { ctx, sizes } = recordingContext();
        drawStyledGauge(ctx, { left: 0, top: 0, width: 175, height: 460 }, gauge(style));

        expect(sizes.get('21.5 set')).toBeGreaterThan(12);
        expect(sizes.get('30')).toBeGreaterThan(10);
    });

    // The mark ended where the text began, and touched it (the Mac, 2026-12-29).
    it('minimal keeps the second value\'s text clear of its mark', () => {
        for (const [width, height] of [[175, 460], [180, 170], [280, 130], [180, 125]] as const) {
            const { ctx, rects, baselines, sizes } = recordingContext();
            drawStyledGauge(ctx, { left: 0, top: 0, width, height }, gauge('minimal'));

            const mark = rects.at(-1)!;
            const textTop = baselines.get('21.5 set')! - 0.7 * sizes.get('21.5 set')!;

            expect(textTop - (mark.top + mark.height)).toBeGreaterThan(height * 0.02);
            expect(baselines.get('21.5 set')).toBeLessThan(height * 0.95);
        }
    });

    // A thermostat's mode (thermostat-tile.md TV-9).
    it.each(STYLES)('%s names the mode in or above the line of its number, smaller than it', (style) => {
        for (const box of [BOX, { left: 0, top: 0, width: 190, height: 280 }]) {
            for (const overrides of [{ status: 'Auto' }, { status: 'Auto', look: { vertical: true } }]) {
                const { ctx, baselines, sizes } = recordingContext();
                drawStyledGauge(ctx, box, gauge(style, overrides));

                expect(baselines.get('Auto')).toBeGreaterThan(0);
                expect(baselines.get('Auto')).toBeLessThan(baselines.get('22.4')! + 1);
                expect(sizes.get('Auto')).toBeLessThan(sizes.get('22.4')!);
            }
        }
    });

    it.each(['arc', 'marker', 'dots', 'blocks', 'glow'] as const)('%s has its number on the dial\'s middle under a mode, clear of it, as the legacy dial (the owner)', (style) => {
        const { ctx, baselines, sizes } = recordingContext();
        drawStyledGauge(ctx, BOX, gauge(style, { status: 'Auto', unitText: '' }));

        // The test context gives every text 0.7 em above its baseline and 0.1 em below.
        const numberTop = baselines.get('22.4')! - 0.7 * sizes.get('22.4')!;
        const modeBottom = baselines.get('Auto')! + 0.1 * sizes.get('Auto')!;
        const secondTop = baselines.get('21.5 set')! - 0.7 * sizes.get('21.5 set')!;

        expect(numberTop - modeBottom).toBeGreaterThan(BOX.height * 0.03);
        expect(secondTop).toBeGreaterThan(baselines.get('22.4')!);
    });

    // The rings list every value in the middle, the second one of them.
    it.each(STYLES.filter((style) => style !== 'rings'))('%s puts the second value at the bottom, as the legacy dial does (the owner)', (style) => {
        for (const box of [BOX, { left: 0, top: 0, width: 190, height: 280 }]) {
            const { ctx, baselines } = recordingContext();
            drawStyledGauge(ctx, box, gauge(style));

            // Below the number, and the lowest text: level with the scale's numbers at most.
            const second = baselines.get('21.5 set')!;
            expect(second).toBeGreaterThan(baselines.get('22.4')!);
            expect(second).toBeLessThanOrEqual(box.height);
            for (const [text, baseline] of baselines) {
                // Within the test context's descent, which it gives every text.
                expect(second, text).toBeGreaterThanOrEqual(baseline - box.height * 0.02);
            }
        }
    });

    // The owner, 2026-10-28, with a screenshot of a ring gauge's "0,1" over "mm".
    it.each(['arc', 'ring'] as const)('%s puts its unit below a comma\'s descender', (style) => {
        const { ctx, baselines, sizes } = recordingContext();
        drawStyledGauge(ctx, BOX, gauge(style, { numberText: '0,1', unitText: 'mm', hasSecond: false }));

        // The test context gives every text 0.7 em above its baseline and 0.1 em below.
        const commaBottom = baselines.get('0,1')! + 0.1 * sizes.get('0,1')!;
        const unitTop = baselines.get('mm')! - 0.7 * sizes.get('mm')!;
        // The gap a number without one has: 0.1 of the free radius, a fifth of the number's height.
        expect(unitTop - commaBottom).toBeCloseTo(0.2 * 0.7 * sizes.get('0,1')!, 3);
    });

    it('draws a ring and a number for each value in the rings style (the owner: several values)', () => {
        const { ctx, texts } = recordingContext();
        drawStyledGauge(ctx, BOX, gauge('rings', {
            readings: [
                { value: 22.4, min: 10, max: 30 },
                { value: 21.5, min: 10, max: 30, text: '21.5' },
                { value: 800, min: 0, max: 3000, text: '800 W' },
                { value: -300, min: -2000, max: 2000, text: '-300 W', color: '#00ff00' },
            ],
        }));

        expect(texts).toEqual(expect.arrayContaining(['22.4', '21.5', '800 W', '-300 W']));
    });

    it('leaves the second value off the scale where it is another quantity, and still shows its number', () => {
        const on = recordingContext();
        const off = recordingContext();
        drawStyledGauge(on.ctx, BOX, gauge('arc'));
        drawStyledGauge(off.ctx, BOX, gauge('arc', { marksSecond: false }));

        expect(off.calls.get('stroke')).toBe((on.calls.get('stroke') ?? 0) - 1);
        expect(off.texts).toContain('21.5 set');
    });

    // A heating and a cooling set point (thermostat-tile.md TV-8).
    const TWO_SETPOINTS = [
        { value: 21, min: 10, max: 30 },
        { value: 20, min: 10, max: 30, color: '#ffffff', markColor: '#ff8a3d', text: '20 – 24' },
        { value: 24, min: 10, max: 30, markColor: '#4fb3ff' },
    ];

    it('marks the values after the second only where asked, each in its mark\'s color', () => {
        const marks = (overrides: Partial<StyledGauge>) => scaleMarks(gauge('arc', { readings: TWO_SETPOINTS, ...overrides }));

        expect(marks({ marksMore: true })).toEqual([{ place: 0.5, color: '#ff8a3d' }, { place: 0.7, color: '#4fb3ff' }]);
        expect(marks({})).toEqual([{ place: 0.5, color: '#ff8a3d' }]);
        expect(marks({ marksMore: true, marksSecond: false })).toEqual([]);
        expect(marks({ marksMore: true, readings: [TWO_SETPOINTS[0]!, { ...TWO_SETPOINTS[1]!, value: null }, TWO_SETPOINTS[2]!] })).toEqual([{ place: 0.7, color: '#4fb3ff' }]);
    });

    // The rings draw every value anyway, and the blocks mark none.
    it.each(STYLES.filter((style) => style !== 'rings' && style !== 'blocks'))('%s draws a mark for each of two set points', (style) => {
        const countOf = (marksMore: boolean) : number => {
            const { ctx, calls } = recordingContext();
            drawStyledGauge(ctx, BOX, gauge(style, { readings: TWO_SETPOINTS, marksMore }));

            return ['stroke', 'fill', 'fillRect'].reduce((sum, name) => sum + (calls.get(name) ?? 0), 0);
        };

        expect(countOf(true)).toBeGreaterThan(countOf(false));
    });
});

describe('gauge styles: places and colors', () => {
    it('places a value on its scale, clamped; none without a value or a scale', () => {
        expect(positionOf({ value: 20, min: 10, max: 30 })).toBe(0.5);
        expect(positionOf({ value: 40, min: 10, max: 30 })).toBe(1);
        expect(positionOf({ value: 0, min: 10, max: 30 })).toBe(0);
        expect(positionOf({ value: null, min: 10, max: 30 })).toBeUndefined();
        expect(positionOf({ value: 5, min: 5, max: 5 })).toBeUndefined();
        expect(positionOf(undefined)).toBeUndefined();
    });

    it('colors by the threshold reached, in any order, the first below them all', () => {
        const thresholds = [{ from: 26, color: 'red' }, { from: 10, color: 'green' }, { from: 22, color: 'yellow' }];

        expect([5, 10, 21.9, 22, 25, 30].map((value) => thresholdColor(thresholds, value))).toEqual(['green', 'green', 'green', 'yellow', 'yellow', 'red']);
        expect(thresholdColor([], 5)).toBeUndefined();
    });

    it('colors the scale along the gradient, or by thresholds in threshold coloring', () => {
        const base = { colors: ['#000000', '#ffffff'], thresholds: [{ from: 10, color: '#00ff00' }, { from: 20, color: '#ff0000' }], readings: [{ value: 0, min: 10, max: 30 }] };

        expect(scaleColor({ ...base, coloring: 'gradient' }, 0)).toBe('#000000');
        expect(scaleColor({ ...base, coloring: 'gradient' }, 1)).toBe('#ffffff');
        expect(scaleColor({ ...base, coloring: 'threshold' }, 0.25)).toBe('#00ff00');
        expect(scaleColor({ ...base, coloring: 'threshold' }, 0.75)).toBe('#ff0000');
    });

    it('colors by thresholds when there are any, unless told otherwise, and gives the legacy dial their steps', () => {
        const thresholds = [{ from: 10, color: '#00ff00' }, { from: 20, color: '#ff0000' }];

        expect(gaugeLookOf({ colors: 'red-green', min: 10, max: 30 })).toMatchObject({ coloring: 'gradient', thresholds: [], look: {} });
        const stepped = gaugeLookOf({ colors: 'red-green', thresholds, min: 10, max: 30 });
        expect(stepped.coloring).toBe('threshold');
        expect(stepped.colors[0]).toBe('#00ff00');
        expect(stepped.colors.at(-1)).toBe('#ff0000');
        expect(gaugeLookOf({ colors: 'red-green', thresholds, coloring: 'gradient', min: 10, max: 30 }).coloring).toBe('gradient');
        expect(thresholdSteps(thresholds, 10, 30)).toHaveLength(200);
    });

    it('colors in one color when told, or when one is set and there are no thresholds, as one threshold over the whole scale (issue #23)', () => {
        const thresholds = [{ from: 10, color: '#00ff00' }];
        const single = gaugeLookOf({ colors: 'red-green', coloring: 'single', color: '#3399ff', min: 0, max: 10 });

        expect(single).toMatchObject({ colors: ['#3399ff', '#3399ff'], thresholds: [{ from: 0, color: '#3399ff' }], coloring: 'threshold' });
        const drawn = { colors: single.colors, thresholds: single.thresholds ?? [], coloring: single.coloring ?? 'gradient', readings: [{ value: 5, min: 0, max: 10 }] };
        expect([0, 0.5, 1].map((position) => scaleColor(drawn, position))).toEqual(['#3399ff', '#3399ff', '#3399ff']);
        expect(gaugeLookOf({ colors: 'red-green', color: '#3399ff', min: 0, max: 10 }).colors).toEqual(['#3399ff', '#3399ff']);
        // Thresholds win where no coloring is set; one color without a color takes the gradient's first.
        expect(gaugeLookOf({ colors: 'red-green', color: '#3399ff', thresholds, min: 0, max: 10 }).coloring).toBe('threshold');
        const first = gaugeLookOf({ colors: 'red-green', min: 0, max: 10 }).colors[0];
        expect(gaugeLookOf({ colors: 'red-green', coloring: 'single', min: 0, max: 10 }).colors).toEqual([first, first]);
    });
});

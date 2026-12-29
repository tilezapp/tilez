import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import type { Constraints } from '@tilez/layout';
import { drawElements } from '../../../src/elements/layout_elements.ts';
import { gaugeValues, unitBox, valueTileContent, valueTileElements, withGaugeValues, type TileFont, type ValueTile } from '../../../src/tiles/value/value_tile.ts';

function valueTile(options: Record<string, unknown>) : ValueTile {
    return TileSchema.parse({ type: 'value', label: 'P1', layout: { x: 1, y: 1, width: 4, height: 4 }, options }) as ValueTile;
}

describe('value tile (legacy NumberComponent and GaugeComponent)', () => {
    it('formats the number with its unit, which is only text', () => {
        const tile = valueTile({ numberFormat: '0.0', unit: '°C' });

        expect(valueTileContent(tile, { value: 21.44 }, { locale: 'en' })).toMatchObject({ numberText: '21.4', unitText: '°C' });
        expect(valueTileContent(tile, { value: null })).toMatchObject({ numberText: '-', unitText: '' });
    });

    it('sizes the unit by the tile\'s unitSize, in percent (tiles spec TU-5)', () => {
        expect(valueTileContent(valueTile({ unit: 'W' }), { value: 1 }).unitScale).toBe(1);
        expect(valueTileContent(valueTile({ unit: 'W', unitSize: 200 }), { value: 1 }).unitScale).toBe(2);
        expect(valueTileContent(valueTile({ unit: 'W', unitSize: 150, gauge: { max: 10 } }), { value: 1 }).unitScale).toBe(1.5);
        expect(() => valueTile({ unitSize: 10 })).toThrow();
        expect(() => valueTile({ unitSize: 1000 })).toThrow();
    });

    it('converts a unit in the transform (tiles spec TU-3)', () => {
        const tile = valueTile({ numberFormat: '0.0', unit: '°C', transform: 'ftoc(value)' });

        expect(valueTileContent(tile, { value: 70.6 }, { locale: 'en' })).toMatchObject({ numberText: '21.4', unitText: '°C' });
        expect(valueTileContent(valueTile({ numberFormat: '0.0', transform: 'ctof(value)' }), { value: 21.44 }, { locale: 'en' }).numberText).toBe('70.6');
    });

    it('transforms the value, for the number and the gauge', () => {
        const number = valueTile({ numberFormat: '0.00', transform: 'value/1000', unit: 'kW' });
        expect(valueTileContent(number, { value: 1534 }, { locale: 'en' })).toMatchObject({ numberText: '1.53', unitText: 'kW' });

        const gauge = valueTile({ transform: 'value/1000', unit: 'kW', gauge: { max: 5 } });
        expect(valueTileContent(gauge, { value: 2500 }).gauge?.value).toBe(2.5);
        expect(valueTileContent(gauge, { value: 2500 })).toMatchObject({ numberText: '3', unitText: 'kW' });
        expect(valueTileContent(gauge, { value: null }).unitText).toBe('');
    });
});

describe('value tile: the unit\'s position (tiles spec TU-6, issue #25)', () => {
    it('is at the right, level with the number\'s top, middle or bottom, or centered below it, the box as large in each', () => {
        // A quarter of the number's height times the unit size; at the right, as wide as the room up to the edge.
        expect(unitBox('right-top', 1)).toEqual({ constraints: { ref: 'unit', left: 'parent.center.X + value.width/2 + value.height*0.025', top: 'value.top', w: 'max(1, parent.right - (parent.center.X + value.width/2 + value.height*0.025))', h: 'value.height*0.25*1' }, align: 'left', valign: 'top' });
        expect(unitBox('right-center', 1)).toMatchObject({ constraints: { centerY: 'value.center.Y' }, valign: 'center' });
        expect(unitBox('right-bottom', 2)).toMatchObject({ constraints: { bottom: 'value.bottom', h: 'value.height*0.25*2' }, valign: 'bottom' });
        // Below, the number's width to use, a quarter of its height: a long unit is not squeezed into the right's narrow box.
        // Under a comma's descender (`hang`).
        expect(unitBox('below', 2)).toMatchObject({ constraints: { centerX: 'parent.center.X', top: 'value.bottom + value.height*((hang.height/100) + 0.08)', w: 'value.width*2', h: 'value.height*0.25*2' }, align: 'center', valign: 'top' });
    });

    it('is at the right, at the top, by default, as before', () => {
        expect(valueTile({}).options.unitPosition).toBe('right-top');
        expect(valueTileContent(valueTile({ unit: 'W' }), { value: 1 }).unitPosition).toBe('right-top');
        expect(() => valueTile({ unitPosition: 'left' })).toThrow();
    });

    interface Drawn {
        text: string;
        size: number;
        left: number;
        width: number;
        baseline: number;
    }

    /**
     * Every character's ink 0.5 em wide, starting 0.1 em right of where it is drawn (a side bearing, as
     * a real "1" has), 0.7 em above the baseline, and a comma's `commaDescent` below it; what is drawn,
     * at which size, and where its ink lies as drawn (squeezed, for a text fitted by height only).
     */
    function recordingContext(commaDescent: number) : { ctx: CanvasRenderingContext2D; drawn: Drawn[] } {
        const drawn: Drawn[] = [];
        // Where a point (x, y) is drawn: (offset + squeeze * x, offsetY + y).
        const saved: { offset: number; offsetY: number; squeeze: number }[] = [];
        let offset = 0;
        let offsetY = 0;
        let squeeze = 1;
        let size = 0;
        const ctx = {
            fontKerning: 'auto',
            set font(value: string) {
                size = Number(/(\d+(?:\.\d+)?)px/.exec(value)?.[1] ?? 0);
            },
            get font() : string {
                return `${size}px value-test`;
            },
            measureText: (text: string) => ({
                actualBoundingBoxLeft: -0.1 * size,
                actualBoundingBoxRight: (text.length * 0.5 + 0.1) * size,
                actualBoundingBoxAscent: 0.7 * size,
                actualBoundingBoxDescent: text.includes(',') ? commaDescent * size : 0,
            }),
            save: () => saved.push({ offset, offsetY, squeeze }),
            restore: () => {
                ({ offset, offsetY, squeeze } = saved.pop() ?? { offset: 0, offsetY: 0, squeeze: 1 });
            },
            translate: (x: number, y: number) => {
                offset += squeeze * x;
                offsetY += y;
            },
            scale: (x: number) => {
                squeeze *= x;
            },
            fillText: (text: string, x: number, y: number) => drawn.push({ text, size, left: offset + squeeze * (x + 0.1 * size), width: squeeze * text.length * 0.5 * size, baseline: offsetY + y }),
        };

        return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
    }

    const font: TileFont = { family: 'value-test', metrics: { capHeight: 0.7, descent: 0.2 } };
    const draw = (width: number, height: number, value: number, unitSize = 100) : Drawn[] => {
        const { ctx, drawn } = recordingContext(0);
        drawElements(ctx, { left: 0, top: 0, width, height }, valueTileElements(valueTileContent(valueTile({ unit: 'kW', numberFormat: '0', unitSize }), { value }), font));

        return drawn;
    };
    // A comma 0.14 em below the baseline: a fifth of the digits' 0.7 em. A font of its own, as ink is cached by font.
    const commaFont: TileFont = { family: 'value-comma-test', metrics: { capHeight: 0.7, descent: 0.2 } };
    const drawWithComma = (width: number, height: number, options: Record<string, unknown>) : Drawn[] => {
        const { ctx, drawn } = recordingContext(0.14);
        drawElements(ctx, { left: 0, top: 0, width, height }, valueTileElements(valueTileContent(valueTile({ unit: 'kW', numberFormat: '0.0', ...options }), { value: 1.5 }), commaFont));

        return drawn;
    };

    it('at the right, leaves a comma\'s descender room above the bottom tenth of the area, with a comma or without', () => {
        const [number, unit] = drawWithComma(400, 100, {});

        // The box 80 / 1.2 high, from a tenth down: the digits from 10 to 76.7, a comma down to 90.
        const height = 80 / 1.2;
        expect(number?.size).toBeCloseTo(height / 0.7, 6);
        expect((number?.baseline ?? 0) - 0.7 * (number?.size ?? 0)).toBeCloseTo(10, 6);
        expect((number?.baseline ?? 0) + 0.14 * (number?.size ?? 0)).toBeCloseTo(90, 6);
        expect(unit?.size).toBeCloseTo(height * 0.25 / 0.7, 6);
    });

    it('below, puts the unit under a comma\'s descender', () => {
        const [number, unit] = drawWithComma(400, 100, { unitPosition: 'below' });

        // The unit's ink starts 0.08 of the number's height below the comma's.
        const numberHeight = 0.7 * (number?.size ?? 0);
        const commaBottom = (number?.baseline ?? 0) + 0.14 * (number?.size ?? 0);
        expect((unit?.baseline ?? 0) - 0.7 * (unit?.size ?? 0)).toBeCloseTo(commaBottom + 0.08 * numberHeight, 6);
    });

    it('at the right, gives the number the width that leaves the unit, a quarter of its height, on both sides', () => {
        const drawn = draw(200, 100, 1);

        // The measured texts are not drawn: the number and the unit only.
        expect(drawn.map((each) => each.text)).toEqual(['1', 'kW']);
        const [number, unit] = drawn;
        // The number fills the height of its box (80 / 0.7 em) and is centered in the area.
        expect(number?.size).toBeCloseTo(80 / 0.7, 6);
        expect((number?.left ?? 0) + (number?.width ?? 0) / 2).toBeCloseTo(100, 6);
        // The unit a quarter of its height (20 / 0.7 em), just after the number's ink, a gap of 2 apart, and inside the area.
        expect(unit?.size).toBeCloseTo(20 / 0.7, 6);
        expect(unit?.left).toBeCloseTo(100 + (number?.width ?? 0) / 2 + 2, 6);
        expect((unit?.left ?? 0) + (unit?.width ?? 0)).toBeLessThanOrEqual(200);
    });

    it('at the right, squeezes a long number between the unit\'s room on either side, still as high as its box', () => {
        const [number, unit] = draw(200, 100, 123);

        // As high as its box; as wide as the area less the unit (1 / 0.7 em of a quarter of 80) and the gap (2), twice.
        expect(number?.size).toBeCloseTo(80 / 0.7, 6);
        const numberWidth = 200 - 2 * (20 / 0.7 + 2);
        expect(number?.width).toBeCloseTo(numberWidth, 6);
        expect(number?.left).toBeCloseTo(100 - numberWidth / 2, 6);
        // The unit at full size after it, up to the area's edge.
        expect(unit?.size).toBeCloseTo(20 / 0.7, 6);
        expect(unit?.left).toBeCloseTo(100 + numberWidth / 2 + 2, 6);
        expect((unit?.left ?? 0) + (unit?.width ?? 0)).toBeCloseTo(200, 6);
    });

    it('at the right, makes a number smaller where it would be squeezed beyond its limit, the unit still a quarter of it', () => {
        const [number, unit] = draw(200, 400, 12345678);

        // Its width at the narrowest squeeze (0.6) plus the unit and the gap on both sides fill the area:
        // per pixel of height, 8 × 0.5 / 0.7 × 0.6 and twice 0.5 / 0.7 × 0.5 + 0.025.
        const height = 200 / (8 * 0.5 / 0.7 * 0.6 + 0.5 / 0.7 + 0.05);
        expect(number?.size).toBeCloseTo(height / 0.7, 6);
        expect(number?.width).toBeCloseTo(8 * 0.5 * (height / 0.7) * 0.6, 6);
        expect((number?.left ?? 0) + (number?.width ?? 0) / 2).toBeCloseTo(100, 6);
        expect(unit?.size).toBeCloseTo(height * 0.25 / 0.7, 6);
        expect((unit?.left ?? 0) + (unit?.width ?? 0)).toBeCloseTo(200, 6);
    });

    it('at the right, makes the number smaller beside a large unit, so that the unit keeps its size', () => {
        const [number, unit] = draw(200, 100, 1, 400);

        // The unit as high as the number (400 %): per pixel of height, 0.5 / 0.7 × 0.6 for the number
        // and twice 2 × 0.5 / 0.7 × 0.5 × 4 + 0.025 for the unit and the gap.
        const height = 200 / (0.5 / 0.7 * 0.6 + 2 * 0.5 / 0.7 * 2 + 0.05);
        expect(number?.size).toBeCloseTo(height / 0.7, 6);
        expect(unit?.size).toBeCloseTo(height / 0.7, 6);
        expect((unit?.left ?? 0) + (unit?.width ?? 0)).toBeCloseTo(200, 6);
    });

    it('at the right, keeps the unit a quarter of a short number\'s height in a narrow area', () => {
        const [number, unit] = draw(100, 200, 1);

        // The unit and the gap, twice, leave less than the number's box height allows: the number is smaller.
        const height = 100 / (0.5 / 0.7 * 0.6 + 2 * 0.5 / 0.7 * 0.5 + 0.05);
        expect(height).toBeLessThan(160);
        expect(number?.size).toBeCloseTo(height / 0.7, 6);
        expect(unit?.size).toBeCloseTo(height * 0.25 / 0.7, 6);
        expect((unit?.left ?? 0) + (unit?.width ?? 0)).toBeCloseTo(100, 6);
    });

    const drawAligned = (valueAlign: 'left' | 'right', value: number, options: Record<string, unknown> = {}) : Drawn[] => {
        const { ctx, drawn } = recordingContext(0);
        drawElements(ctx, { left: 0, top: 0, width: 200, height: 100 }, valueTileElements(valueTileContent(valueTile({ unit: 'kW', numberFormat: '0', ...options }), { value }, { valueAlign }), font));

        return drawn;
    };
    const right = (drawn: Drawn | undefined) : number => (drawn?.left ?? 0) + (drawn?.width ?? 0);

    it('takes the content position over the value alignment, across and up and down (tile-layout.md TL-2, TL-6)', () => {
        expect(valueTileContent(valueTile({}), { value: 1 }, { valueAlign: 'left', contentPosition: 'bottom-right' })).toMatchObject({ align: 'right', vertical: 'bottom' });
        expect(valueTileContent(valueTile({}), { value: 1 }, { valueAlign: 'left' })).toMatchObject({ align: 'left', vertical: undefined });
    });

    it('puts a number that has room above and below it at the top, in the middle or at the bottom (TL-2, TL-3)', () => {
        const baseline = (contentPosition?: 'top-center' | 'middle-center' | 'bottom-center') : number => {
            const { ctx, drawn } = recordingContext(0);
            drawElements(ctx, { left: 0, top: 0, width: 100, height: 300 }, valueTileElements(valueTileContent(valueTile({ numberFormat: '0' }), { value: 1234 }, { contentPosition }), font));

            return drawn[0]?.baseline ?? Number.NaN;
        };
        const top = baseline('top-center');
        const middle = baseline('middle-center');
        const bottom = baseline('bottom-center');

        expect(top).toBeLessThan(middle);
        expect(middle).toBeLessThan(bottom);
        expect(bottom).toBeLessThanOrEqual(300);
        // Without a position, where it was before: a tenth down.
        expect(baseline()).toBeCloseTo(top + 30, 6);
    });

    it('puts the number in a room of the content size at its position, the rest of the tile left free (TL-4)', () => {
        const drawNumber = (contentSize?: number) : Drawn | undefined => {
            const { ctx, drawn } = recordingContext(0);
            drawElements(ctx, { left: 0, top: 0, width: 200, height: 200 }, valueTileElements(valueTileContent(valueTile({ numberFormat: '0' }), { value: 42 }, { contentPosition: 'top-left', contentSize }), font));

            return drawn[0];
        };
        const whole = drawNumber();
        const half = drawNumber(50);

        expect(half?.size).toBeCloseTo((whole?.size ?? 0) / 2, 6);
        expect(half?.left).toBeCloseTo(0, 6);
        expect(half?.baseline ?? 0).toBeLessThan(100);
    });

    it('is centered unless the tile style aligns it (TS-15)', () => {
        expect(valueTileContent(valueTile({}), { value: 1 }).align).toBe('center');
        expect(valueTileContent(valueTile({}), { value: 1 }, { valueAlign: 'left' }).align).toBe('left');
    });

    it('at the left, starts the number at the area\'s left, the unit just after it, as large as centered', () => {
        const [number, unit] = drawAligned('left', 1);

        expect(number?.size).toBeCloseTo(80 / 0.7, 6);
        expect(number?.left).toBeCloseTo(0, 6);
        expect(unit?.size).toBeCloseTo(20 / 0.7, 6);
        expect(unit?.left).toBeCloseTo(right(number) + 2, 6);
    });

    it('at the right, ends the unit at the area\'s right, the number just before it', () => {
        const [number, unit] = drawAligned('right', 1);

        expect(number?.size).toBeCloseTo(80 / 0.7, 6);
        expect(right(unit)).toBeCloseTo(200, 6);
        expect(unit?.left).toBeCloseTo(right(number) + 2, 6);
    });

    it('at the left or the right, squeezes a long number into the area less the unit\'s room on one side only', () => {
        for (const align of ['left', 'right'] as const) {
            const [number, unit] = drawAligned(align, 123);

            // As high as its box; as wide as the area less the unit (1 / 0.7 em of a quarter of 80) and the gap (2), once.
            const numberWidth = 200 - (20 / 0.7 + 2);
            expect(number?.size).toBeCloseTo(80 / 0.7, 6);
            expect(number?.left).toBeCloseTo(0, 6);
            expect(number?.width).toBeCloseTo(numberWidth, 6);
            expect(unit?.left).toBeCloseTo(numberWidth + 2, 6);
            expect(right(unit)).toBeCloseTo(200, 6);
        }
    });

    it('below, lines the unit up with the number, at the area\'s left or right', () => {
        const [leftNumber, leftUnit] = drawAligned('left', 1, { unitPosition: 'below' });
        expect(leftNumber?.left).toBeCloseTo(0, 6);
        expect(leftUnit?.left).toBeCloseTo(0, 6);

        const [rightNumber, rightUnit] = drawAligned('right', 1, { unitPosition: 'below' });
        expect(right(rightNumber)).toBeCloseTo(200, 6);
        expect(right(rightUnit)).toBeCloseTo(200, 6);
    });

    it('lines the caption up as the number, or as the style says (SR-9)', () => {
        const drawCaption = (data: { valueAlign?: 'left' | 'right'; captionAlign?: 'left' | 'center' | 'right' }) : Drawn | undefined => {
            const { ctx, drawn } = recordingContext(0);
            drawElements(ctx, { left: 0, top: 0, width: 200, height: 100 }, valueTileElements(valueTileContent(valueTile({ unit: 'kW', numberFormat: '0', caption: 'ok' }), { value: 1 }, data), font));

            return drawn.find((each) => each.text === 'ok');
        };

        expect(drawCaption({ valueAlign: 'left' })?.left).toBeCloseTo(0, 6);
        expect(right(drawCaption({ valueAlign: 'right' }))).toBeCloseTo(200, 6);
        expect(right(drawCaption({ valueAlign: 'left', captionAlign: 'right' }))).toBeCloseTo(200, 6);
        const centered = drawCaption({});
        expect((centered?.left ?? 0) + (centered?.width ?? 0) / 2).toBeCloseTo(100, 6);
    });

    it('takes the unit\'s size in each position', () => {
        expect(valueTileContent(valueTile({ unit: 'W', unitPosition: 'below', unitSize: 150 }), { value: 1 })).toMatchObject({ unitPosition: 'below', unitScale: 1.5 });
    });
});

describe('value tile: caption (dashboard-editor SR-8, SR-9)', () => {
    const font: TileFont = { family: 'sans-serif', metrics: { capHeight: 0.7, descent: 0.2 } };
    const areas = (options: Record<string, unknown>, data: { valueAlign?: 'left' | 'right'; caption?: string; captionHeight?: number } = {}) : Constraints[] => valueTileElements(valueTileContent(valueTile(options), { value: 1 }, data), font).map((element) => element.constraints);

    it('has none unless the tile or one of its rules has one', () => {
        expect(valueTileContent(valueTile({}), { value: 1 }).caption).toBeUndefined();
        // Gray and 60 % of the title height by default, whatever the text color (SR-9).
        const caption = valueTileContent(valueTile({ caption: 'Comfortable' }), { value: 1 }, { textColor: '#88aaff' }).caption;
        expect(caption).toMatchObject({ text: 'Comfortable', color: '#808080' });
        expect(caption?.height).toBeCloseTo(26 * 0.6, 6);
        expect(caption?.align).toBeUndefined();
        expect(valueTileContent(valueTile({ caption: 'x' }), { value: 1 }, { captionHeight: 30, captionColor: '#ff0000', captionAlign: 'right' }).caption).toMatchObject({ height: 30, color: '#ff0000', align: 'right' });
    });

    it("takes the rules' caption over the tile's, and keeps its room while no rule gives one", () => {
        expect(valueTileContent(valueTile({ caption: 'Normal' }), { value: 1 }, { caption: 'Warm' }).caption?.text).toBe('Warm');
        const ruled = valueTile({ styleRules: [{ when: 'value > 25', caption: 'Warm' }] });
        expect(valueTileContent(ruled, { value: 1 }).caption).toMatchObject({ text: '' });
    });

    it('is a strip at the bottom as high as its size, a quarter of the area at most, the value above it', () => {
        const [caption, component] = areas({ caption: 'Comfortable' }, { captionHeight: 15 });

        expect(caption).toMatchObject({ ref: 'caption', bottom: 'parent.bottom', h: 'min(15, parent.height*0.25)', w: 'parent.width' });
        expect(component).toMatchObject({ bottom: 'caption.top', top: 'parent.top' });
        const elements = valueTileElements(valueTileContent(valueTile({ caption: 'Comfortable' }), { value: 1 }, { valueAlign: 'left' }), font);
        expect(elements).toHaveLength(2);
    });

    it('sits above a sparkline below the value, and over one behind it', () => {
        const [, belowCaption, belowComponent] = areas({ caption: 'x', sparkline: {} });
        expect(belowCaption).toMatchObject({ bottom: 'sparkline.top - parent.height/25' });
        expect(belowComponent).toMatchObject({ bottom: 'caption.top' });

        const [, behindCaption] = areas({ caption: 'x', sparkline: { placement: 'behind' } });
        expect(behindCaption).toMatchObject({ bottom: 'parent.bottom' });
    });

    it('is in the file as a tile option and on a style rule', () => {
        expect(valueTile({ caption: 'A', styleRules: [{ when: 'value > 1', caption: 'B' }] }).options).toMatchObject({ caption: 'A', styleRules: [{ caption: 'B' }] });
    });
});

describe('value tile: sparkline (tiles spec §3)', () => {
    const font: TileFont = { family: 'sans-serif', metrics: { capHeight: 0.7, descent: 0.2 } };
    const areas = (options: Record<string, unknown>) : Constraints[] => valueTileElements(valueTileContent(valueTile(options), { value: 1 }), font).map((element) => element.constraints);

    it('puts the sparkline in a strip below the value when left out, the value above it', () => {
        const [sparkline, component] = areas({ sparkline: {} });

        expect(valueTile({ sparkline: {} }).options.sparkline?.placement).toBe('below');
        expect(sparkline).toMatchObject({ bottom: 'parent.bottom', h: 'parent.height*0.2' });
        expect(component).toMatchObject({ bottom: 'sparkline.top - parent.height/25' });
    });

    it('puts it across the whole tile behind the value, drawn first, the value as without one (SP-11)', () => {
        const [sparkline, component] = areas({ sparkline: { placement: 'behind' } });

        expect(sparkline).toMatchObject({ bottom: 'parent.bottom', w: 'parent.width', h: 'parent.height*1' });
        expect(component).toEqual(areas({})[0]);
        expect(() => valueTile({ sparkline: { placement: 'above' } })).toThrow();
    });

    it('is as high as the tile says, in percent, at the bottom, below or behind; the value above it when below (SP-12, issue #29)', () => {
        const [below, component] = areas({ sparkline: { height: 35 } });
        expect(below).toMatchObject({ bottom: 'parent.bottom', h: 'parent.height*0.35' });
        expect(component).toMatchObject({ bottom: 'sparkline.top - parent.height/25' });

        const [behind, over] = areas({ sparkline: { placement: 'behind', height: 50 } });
        expect(behind).toMatchObject({ bottom: 'parent.bottom', h: 'parent.height*0.5' });
        expect(over).toEqual(areas({})[0]);
        expect(() => valueTile({ sparkline: { height: 0 } })).toThrow();
        expect(() => valueTile({ sparkline: { height: 120 } })).toThrow();
    });
});

describe('value tile: gauge styles (docs/specs/gauge-styles.md)', () => {
    const tile = (gauge: Record<string, unknown>) : ValueTile => TileSchema.parse({ type: 'value', layout: { x: 1, y: 1, width: 4, height: 4 }, options: { unit: 'W', gauge } }) as ValueTile;

    it('takes the style from the tile style, ticks when none, and gives the values beyond the second with their own scales', () => {
        const value = tile({
            max: 1000,
            secondary: { source: 'total', numberFormat: '0.00', unit: ' kWh' },
            more: [{ source: 'home', unit: ' W', max: 3000 }, { source: 'grid', unit: ' W', min: -2000, max: 2000, color: '#00ff00' }],
            thresholds: [{ from: 0, color: '#ff0000' }, { from: 500, color: '#00ff00' }],
        });

        expect(valueTileContent(value, { value: 600, secondary: 1.5 }).gauge?.style).toBe('ticks');
        const content = valueTileContent(value, { value: 600, secondary: 1.5, more: [800, null] }, { gaugeStyle: 'rings', locale: 'en' });
        expect(content.gauge).toMatchObject({
            style: 'rings',
            secondaryValue: 1.5,
            secondaryText: '1.50 kWh',
            coloring: 'threshold',
            more: [
                { value: 800, min: 0, max: 3000, text: '800 W' },
                { value: null, min: -2000, max: 2000, color: '#00ff00', text: '- W' },
            ],
        });
        // The second value is another quantity here: not on the scale unless the look says so.
        expect(content.gauge?.marksSecond).toBeUndefined();
    });

    it('gives the values on its scales for moving them, and draws moved values with the texts as they are (§7)', () => {
        const value = tile({ max: 1000, secondary: { source: 'total', unit: ' kWh' }, more: [{ source: 'home', unit: ' W', max: 3000 }] });
        const content = valueTileContent(value, { value: 600, secondary: 2, more: [800] }, { gaugeStyle: 'rings', locale: 'en' });

        expect(gaugeValues(content)).toEqual([600, 2, 800]);
        const moved = withGaugeValues(content, [300, 1, 400]);
        expect(moved.gauge).toMatchObject({ value: 300, secondaryValue: 1, more: [{ value: 400, text: '800 W' }] });
        expect(moved.numberText).toBe(content.numberText);
        expect(moved.gauge?.secondaryText).toBe(content.gauge?.secondaryText);
        expect(content.gauge?.value).toBe(600);

        // A gauge that gained a value while moving keeps the new one's own; no gauge, no values.
        expect(withGaugeValues(content, [300]).gauge).toMatchObject({ value: 300, secondaryValue: 2, more: [{ value: 800 }] });
        const plain = valueTileContent(valueTile({ unit: 'W' }), { value: 5 });
        expect(gaugeValues(plain)).toEqual([]);
        expect(withGaugeValues(plain, [1])).toBe(plain);
    });
});

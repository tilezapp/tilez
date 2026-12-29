import { describe, expect, it } from 'vitest';
import { dotSpeed, drawQuietSolar, quietSolarContent, type QuietFlowStates } from '../../../src/tiles/solar/solar_quiet.ts';
import { TILE_FONT } from '../../../src/view/theme.ts';

const NO_VALUES = { load: null, pv: null, batteryCharge: null, grid: null, gridVoltage: null, batterySoc: null };
const SUNNY = { load: 610, pv: 4820.4, batteryCharge: -2400, grid: -1810, gridVoltage: 235.6, batterySoc: 64 };

/** Just enough of a 2D context: records texts, lines (the tracks), and the dots each fill draws. */
function recordingContext() {
    const texts: { text: string; x: number }[] = [];
    const lines: { from: number[]; to: number[] }[] = [];
    const dotRuns: number[][][] = [];
    let path: number[][] = [];
    let dots: number[][] = [];
    const ctx = {
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {
            path = [];
            dots = [];
        },
        moveTo: (x: number, y: number) => path.push([x, y]),
        lineTo: (x: number, y: number) => path.push([x, y]),
        arc: (x: number, y: number, radius: number) => {
            if (radius < 2) {
                dots.push([x, y]);
            }
        },
        fill() {
            if (dots.length > 0) {
                dotRuns.push(dots);
            }
        },
        stroke() {
            if (path.length === 2) {
                lines.push({ from: path[0]!, to: path[1]! });
            }
        },
        fillText: (text: string, x: number) => texts.push({ text, x }),
    };

    return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, lines, dotRuns };
}

const freshStates = () : QuietFlowStates => ({ pv: { offset: 0 }, home: { offset: 0 }, grid: { offset: 0 }, battery: { offset: 0 } });

describe('solar tile, quiet cross (SO-2)', () => {
    it('shows a sunny moment with export and charging in words', () => {
        const content = quietSolarContent(SUNNY, true, 'nl-BE');

        expect([content.pvText, content.loadText, content.gridText, content.socText]).toEqual(['4820 W', '610 W', '1810 W', '64%']);
        expect(content.gridDetail).toBe('Exporting · 236 V');
        expect(content.batteryDetail).toBe('Charging · 2400 W');
        expect(content.batteryIcon).toBe('battery-three-quarters');
        // Out to the grid and into the battery: both away from the middle.
        expect(content.grid).toEqual({ power: 1810, towardsHub: false });
        expect(content.battery).toEqual({ power: 2400, towardsHub: false });
        expect(content.pv).toEqual({ power: 4820.4, towardsHub: true });
        expect(content.home).toEqual({ power: 610, towardsHub: false });
    });

    it('treats 50 W or less in or out of the grid and battery as nothing', () => {
        const content = quietSolarContent({ ...NO_VALUES, grid: 50, batteryCharge: -50, gridVoltage: 231 }, true);

        expect(content.grid.power).toBe(0);
        expect(content.gridText).toBe('50 W');
        expect(content.gridDetail).toBe('231 V');
        expect(content.battery.power).toBe(0);
        expect(content.batteryDetail).toBe('Idle');
    });

    it('shows importing and discharging as flowing towards the middle', () => {
        const content = quietSolarContent({ ...NO_VALUES, load: 1240, grid: 260, batteryCharge: 980, batterySoc: 41 }, true);

        expect(content.gridDetail).toBe('Importing');
        expect(content.grid.towardsHub).toBe(true);
        expect(content.batteryDetail).toBe('Discharging · 980 W');
        expect(content.battery.towardsHub).toBe(true);
    });

    it('shows no data as dashes', () => {
        const content = quietSolarContent(NO_VALUES, true);

        expect([content.pvText, content.loadText, content.gridText, content.socText, content.gridDetail, content.batteryDetail])
            .toEqual(['–', '–', '–', '–', '', '']);
        expect(content.batteryIcon).toBe('battery-empty');
    });

    it('picks the battery icon by level', () => {
        const iconAt = (soc: number) => quietSolarContent({ ...NO_VALUES, batterySoc: soc }, true).batteryIcon;

        expect([iconAt(5), iconAt(25), iconAt(50), iconAt(80), iconAt(100)])
            .toEqual(['battery-empty', 'battery-quarter', 'battery-half', 'battery-three-quarters', 'battery-full']);
    });

    it('runs the dots faster with more power, on a log scale', () => {
        expect(dotSpeed(0)).toBe(0);
        expect(dotSpeed(50)).toBeGreaterThan(10);
        expect(dotSpeed(500)).toBeGreaterThan(dotSpeed(50));
        expect(dotSpeed(5000)).toBeGreaterThan(dotSpeed(500));
        // Five kilowatts is not a hundred times as fast as 50 W.
        expect(dotSpeed(5000) / dotSpeed(50)).toBeLessThan(6);
    });

    it('draws dots only where power flows, in its direction', () => {
        const values = { ...NO_VALUES, load: 486, pv: 263, grid: 223, batteryCharge: 0, batterySoc: 100 };
        const content = quietSolarContent(values, true);
        const states = freshStates();
        const box = { left: 0, top: 0, width: 320, height: 300 };
        const first = recordingContext();
        const second = recordingContext();

        drawQuietSolar(first.ctx, box, content, {}, states, 0, TILE_FONT, '#ffffff');
        drawQuietSolar(second.ctx, box, content, {}, states, 100, TILE_FONT, '#ffffff');

        // Four tracks; dots on solar, grid and house, not on the idle battery.
        expect(first.lines).toHaveLength(4);
        expect(first.dotRuns).toHaveLength(3);
        // The grid (on the left of the hub, at 160) imports: its dots move right, towards the middle.
        const gridDots = (run: number[][][]) => run.find((dots) => dots.every(([x]) => x! < 160))!;
        expect(gridDots(second.dotRuns)[0]![0]).toBeGreaterThan(gridDots(first.dotRuns)[0]![0]!);
    });

    it('leaves the battery out when the tile has no battery source', () => {
        const { ctx, lines, texts } = recordingContext();
        const content = quietSolarContent({ ...NO_VALUES, load: 486, pv: 263 }, false);

        drawQuietSolar(ctx, { left: 0, top: 0, width: 320, height: 300 }, content, {}, freshStates(), 0, TILE_FONT, '#ffffff');

        expect(lines).toHaveLength(3);
        expect(texts.map((text) => text.text)).toEqual(['263 W', 'Solar', '–', '486 W', 'House']);
    });

    it('spreads its arms on a wide tile, up to a limit, then centers the cross', () => {
        const content = quietSolarContent({ ...NO_VALUES, load: 486, grid: 223 }, false);
        const xOf = (width: number, text: string) => {
            const { ctx, texts } = recordingContext();

            drawQuietSolar(ctx, { left: 0, top: 0, width, height: 300 }, content, {}, freshStates(), 0, TILE_FONT, '#ffffff');

            return texts.find((label) => label.text === text)!.x;
        };

        // At scale 1: the grid and the house 60 from the design's edges.
        expect([xOf(320, '223 W'), xOf(320, '486 W')]).toEqual([60, 260]);
        // Wider, the arms spread.
        expect([xOf(420, '223 W'), xOf(420, '486 W')]).toEqual([60, 360]);
        // Up to 520; beyond that the cross keeps its shape (the margin is in the translation).
        expect([xOf(1000, '223 W'), xOf(1000, '486 W')]).toEqual([60, 460]);
    });

    it('moves the dots on by their speed', () => {
        const { ctx } = recordingContext();
        const content = quietSolarContent({ ...NO_VALUES, load: 1000 }, false);
        const states = freshStates();
        const box = { left: 0, top: 0, width: 320, height: 300 };

        drawQuietSolar(ctx, box, content, {}, states, 1000, TILE_FONT, '#ffffff');
        drawQuietSolar(ctx, box, content, {}, states, 1200, TILE_FONT, '#ffffff');

        expect(states.home.offset).toBeCloseTo(0.2 * dotSpeed(1000));
        expect(states.pv.offset).toBe(0);
    });

    it('keeps the dots in place when painted again at the same time, as on a display\'s page (displays.md DY-22)', () => {
        const { ctx } = recordingContext();
        const content = quietSolarContent({ ...NO_VALUES, load: 1000 }, false);
        const states = freshStates();
        const box = { left: 0, top: 0, width: 320, height: 300 };

        drawQuietSolar(ctx, box, content, {}, states, 0, TILE_FONT, '#ffffff');
        drawQuietSolar(ctx, box, content, {}, states, 0, TILE_FONT, '#ffffff');

        expect(states.home.offset).toBe(0);
    });
});

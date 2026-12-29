import { cssColor } from './color.ts';

/**
 * An analog clock's dial (docs/specs/clock-tile.md CL-5): a thin ring, a tick for each minute and a
 * longer one for each hour, the hour and minute hands in the text color, and optionally a seconds
 * hand in red. No figures: the ticks read at any size. Sizes are parts of the radius, so that the
 * dial looks the same small and large.
 */

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Dial {
    readonly centerX: number;
    readonly centerY: number;
    readonly radius: number;
    /** Degrees clockwise from twelve o'clock. */
    readonly hour: number;
    readonly minute: number;
    /** Undefined: no seconds hand. */
    readonly second: number | undefined;
    readonly color: string;
}

/** A station clock's red, which reads against the light and the dark tiles alike. */
export const SECONDS_HAND_COLOR = '#e5483b';

/** A line from `from` to `to` along `degrees` (parts of the radius; below 0 behind the center). */
function hand(ctx: Context, dial: Dial, degrees: number, from: number, to: number, width: number) : void {
    const radians = (degrees * Math.PI) / 180;
    const x = Math.sin(radians);
    const y = -Math.cos(radians);
    const { centerX, centerY, radius } = dial;

    ctx.lineWidth = width * radius;
    ctx.beginPath();
    ctx.moveTo(centerX + x * from * radius, centerY + y * from * radius);
    ctx.lineTo(centerX + x * to * radius, centerY + y * to * radius);
    ctx.stroke();
}

function dot(ctx: Context, dial: Dial, size: number) : void {
    ctx.beginPath();
    ctx.arc(dial.centerX, dial.centerY, size * dial.radius, 0, 2 * Math.PI);
    ctx.fill();
}

export function drawClockDial(ctx: Context, dial: Dial) : void {
    if (dial.radius <= 0) {
        return;
    }

    const color = cssColor(dial.color);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = 'round';

    // The ring, faint, so that the ticks and hands stand out.
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 0.02 * dial.radius;
    ctx.beginPath();
    ctx.arc(dial.centerX, dial.centerY, 0.98 * dial.radius, 0, 2 * Math.PI);
    ctx.stroke();

    for (let minute = 0; minute < 60; minute++) {
        const isHour = minute % 5 === 0;

        ctx.globalAlpha = isHour ? 1 : 0.5;
        ctx.lineCap = isHour ? 'round' : 'butt';
        hand(ctx, dial, minute * 6, isHour ? 0.78 : 0.86, 0.92, isHour ? 0.04 : 0.015);
    }

    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    hand(ctx, dial, dial.hour, -0.08, 0.5, 0.075);
    hand(ctx, dial, dial.minute, -0.08, 0.76, 0.05);
    dot(ctx, dial, 0.07);

    if (dial.second !== undefined) {
        ctx.strokeStyle = SECONDS_HAND_COLOR;
        ctx.fillStyle = SECONDS_HAND_COLOR;
        hand(ctx, dial, dial.second, -0.18, 0.86, 0.018);
        dot(ctx, dial, 0.04);
    }

    ctx.restore();
}

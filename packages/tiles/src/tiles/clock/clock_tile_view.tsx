import { useEffect, useState, type ReactNode } from 'react';
import { drawClockDial } from '../../elements/clock_dial.ts';
import { drawText, layoutText, type TextStyle } from '../../elements/flex_label.ts';
import { CanvasView } from '../../view/canvas_view.tsx';
import { TILE_FONT } from '../../view/theme.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { useTileTextColor } from '../../view/tile_style.ts';
import { DEFAULT_VALUE_COLOR } from '../value/value_tile.ts';
import {
    DATE_GAP,
    DIGITAL_DATE_HEIGHT,
    DIGITAL_TIME_HEIGHT,
    clockContent,
    clockTickMs,
    dialPlace,
    msUntilTick,
    type ClockContent,
    type ClockTile,
} from './clock_tile.ts';

type Context = CanvasRenderingContext2D;

const TEXT_STYLE: TextStyle = { family: TILE_FONT.family, metrics: TILE_FONT.metrics, align: 'center', valign: 'top' };

/** The time now, again just after each whole second or minute (`tickMs`), and when the page shows again after being hidden. */
function useNow(tickMs: number) : number {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;

        const tick = () : void => {
            const time = Date.now();

            setNow(time);
            clearTimeout(timer);
            timer = setTimeout(tick, msUntilTick(time, tickMs));
        };

        // Timers are held back in a hidden page; it shows the right time at once when it comes back.
        const onVisible = () : void => {
            if (document.visibilityState === 'visible') {
                tick();
            }
        };

        tick();
        document.addEventListener('visibilitychange', onVisible);

        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [tickMs]);

    return now;
}

/** The figure drawn widest in the tile's font (CL-8). */
function widestDigit(ctx: Context) : string {
    ctx.font = `100px ${TILE_FONT.family}`;
    let widest = '0';
    let widestWidth = 0;

    for (const digit of '0123456789') {
        const { width } = ctx.measureText(digit);

        if (width > widestWidth) {
            widest = digit;
            widestWidth = width;
        }
    }

    return widest;
}

/**
 * The time above the date, each as large as its share of the height and the width allow, the two
 * centered together (CL-7). The time's size is that of the same text with every figure the widest,
 * so that it does not change as the minutes go by (CL-8).
 */
function drawDigital(ctx: Context, width: number, height: number, time: string | undefined, date: string | undefined, color: string) : void {
    const timeHeight = date === undefined ? height : height * DIGITAL_TIME_HEIGHT;
    const dateHeight = time === undefined ? height : height * DIGITAL_DATE_HEIGHT;
    const timeStyle = time === undefined ? undefined : { ...TEXT_STYLE, size: layoutText(ctx, time.replace(/\d/g, widestDigit(ctx)), width, timeHeight, TEXT_STYLE).size };
    const timeBounds = time === undefined || timeStyle === undefined ? undefined : layoutText(ctx, time, width, timeHeight, timeStyle).bounds;
    const dateLayout = date === undefined ? undefined : layoutText(ctx, date, width, dateHeight, TEXT_STYLE);
    const gap = timeBounds && dateLayout ? dateLayout.bounds.height * DATE_GAP : 0;
    const top = (height - (timeBounds?.height ?? 0) - gap - (dateLayout?.bounds.height ?? 0)) / 2;

    if (time !== undefined && timeStyle && timeBounds) {
        drawText(ctx, time, { left: 0, top: top - timeBounds.top, width, height: timeHeight }, color, timeStyle);
    }

    if (date !== undefined && dateLayout) {
        const dateTop = top + (timeBounds?.height ?? 0) + gap;

        drawText(ctx, date, { left: 0, top: dateTop - dateLayout.bounds.top, width, height: dateHeight }, color, { ...TEXT_STYLE, size: dateLayout.size });
    }
}

function drawClock(ctx: Context, width: number, height: number, content: ClockContent, color: string) : void {
    switch (content.kind) {
        case 'digital':
            drawDigital(ctx, width, height, content.time, content.date, color);
            break;

        case 'analog': {
            const place = dialPlace(width, height, content.date !== undefined);

            drawClockDial(ctx, { ...place, ...content.hands, second: content.showSeconds ? content.hands.second : undefined, color });

            if (content.date !== undefined && place.date) {
                drawText(ctx, content.date, place.date, color, { ...TEXT_STYLE, valign: 'center' });
            }

            break;
        }

        case 'problem':
            drawText(ctx, content.text, { left: 0, top: height * 0.35, width, height: height * 0.3 }, color, { ...TEXT_STYLE, valign: 'center' });
            break;
    }
}

/** The content area of a `clock` tile (docs/specs/clock-tile.md): the time and the date, now. */
export function ClockTileView({ tile }: { tile: ClockTile }) : ReactNode {
    const environment = useTileEnvironment();
    const now = useNow(clockTickMs(tile));
    const content = clockContent(tile, now, environment.locale);
    const color = useTileTextColor(DEFAULT_VALUE_COLOR);

    return (
        <CanvasView
            deps={[JSON.stringify(content), color]}
            draw={(ctx, width, height) => {
                drawClock(ctx, width, height, content, color);
            }}
        />
    );
}

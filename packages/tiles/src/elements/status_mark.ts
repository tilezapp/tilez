import { drawText, layoutText, type FontMetrics, type Rect, type TextStyle } from './flex_label.ts';
import { drawIcon, type IconDefinition } from './icon.ts';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** An icon with a short text that belongs to it: a thermostat's mode, and what it is doing (thermostat-tile.md TV-9). */
export interface StatusMark {
    readonly icon?: IconDefinition | undefined;
    readonly iconColor: string;
    /** None: the icon alone. */
    readonly text?: string | undefined;
    readonly color: string;
    readonly font: { readonly family: string; readonly metrics: FontMetrics };
}

/** The text's box beside the icon, in parts of the icon's height, and the gap between them. */
const TEXT_HEIGHT = 0.95;
const GAP = 0.22;

const textStyle = (mark: StatusMark, options: Partial<TextStyle> = {}) : TextStyle => ({ family: mark.font.family, metrics: mark.font.metrics, ...options });

/** The icon and the text on a line, as one in the middle of `box`; both smaller where they are wider than it. */
export function drawStatusLine(ctx: Context, mark: StatusMark, box: Rect) : void {
    const { icon, text } = mark;

    if (!text) {
        if (icon) {
            const side = Math.min(box.width, box.height);

            drawIcon(ctx, icon, { left: box.left + (box.width - side) / 2, top: box.top + (box.height - side) / 2, width: side, height: side }, mark.iconColor, { fill: true });
        }

        return;
    }

    const style = textStyle(mark, { align: 'left', valign: 'top' });
    const widthAt = (height: number) : number => layoutText(ctx, text, 1e6, height * TEXT_HEIGHT, style).bounds.width + (icon ? height * (1 + GAP) : 0);
    const height = box.height * Math.min(1, box.width / Math.max(1, widthAt(box.height)));
    const width = widthAt(height);
    const middle = box.top + box.height / 2;
    let left = box.left + (box.width - width) / 2;

    if (icon) {
        drawIcon(ctx, icon, { left, top: middle - height / 2, width: height, height }, mark.iconColor, { fill: true });
        left += height * (1 + GAP);
    }

    // The capitals' middle on the icon's, whatever hangs below them.
    const { baseline } = layoutText(ctx, text, 1e6, height * TEXT_HEIGHT, style);

    drawText(ctx, text, { left, top: middle - baseline / 2, width: 1e6, height: height * TEXT_HEIGHT }, mark.color, style);
}

/** The icon with the text under it, for a place beside a number: as one in the middle of `box`. */
export function drawStatusStack(ctx: Context, mark: StatusMark, box: Rect) : void {
    const { icon, text } = mark;

    if (!icon || !text) {
        drawStatusLine(ctx, mark, box);

        return;
    }

    const side = Math.min(box.width, box.height * 0.6);
    const textHeight = Math.min(box.height * 0.36, side * 0.6);
    const top = box.top + (box.height - side - textHeight) / 2;

    drawIcon(ctx, icon, { left: box.left + (box.width - side) / 2, top, width: side, height: side }, mark.iconColor, { fill: true });
    drawText(ctx, text, { left: box.left, top: top + side + textHeight * 0.1, width: box.width, height: textHeight }, mark.color, textStyle(mark, { valign: 'top' }));
}

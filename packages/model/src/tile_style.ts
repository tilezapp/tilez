import { z } from 'zod';
import { ColorSchema, about } from './schema_fields.ts';

/**
 * A background, border or title background meaning none at all (issues #11, #12), also where a
 * default would give one. A transparent color is still a color: a border of it takes its width.
 */
export const NONE = 'none';

export const ColorOrNoneSchema = z.union([ColorSchema, z.literal(NONE)]);

/** The gauge styles (docs/specs/gauge-styles.md); `ticks` is the legacy dial, the default. */
export const GAUGE_STYLES = ['ticks', 'arc', 'marker', 'needle', 'half', 'ring', 'rings', 'blocks', 'glow', 'bar', 'cells', 'thermometer', 'tank', 'bullet', 'dots', 'minimal'] as const;
export type GaugeStyle = (typeof GAUGE_STYLES)[number];
export const GaugeStyleSchema = z.enum(GAUGE_STYLES);
const SizeSchema = z.number().min(0);

/** Where a tile's icon goes (TS-10, issue #21): a corner or the middle of the top or bottom edge. */
export const ICON_POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const;
export type IconPosition = (typeof ICON_POSITIONS)[number];

/** How the editor names them. */
export const ICON_POSITION_LABELS: Readonly<Record<IconPosition, string>> = {
    'top-left': 'Top left',
    'top-center': 'Top middle',
    'top-right': 'Top right',
    'bottom-left': 'Bottom left',
    'bottom-center': 'Bottom middle',
    'bottom-right': 'Bottom right',
};

/** How a tile's title or a value tile's number lines up across its room (TS-14, TS-15). */
export const ALIGNMENTS = ['left', 'center', 'right'] as const;
export type Alignment = (typeof ALIGNMENTS)[number];

/** How the editor names them. */
export const ALIGNMENT_LABELS: Readonly<Record<Alignment, string>> = {
    left: 'Left',
    center: 'Center',
    right: 'Right',
};

/** Where the title goes (tile-layout.md TL-1): above the content, as the legacy tiles had it, or below it. */
export const TITLE_POSITIONS = ['top', 'bottom'] as const;
export type TitlePosition = (typeof TITLE_POSITIONS)[number];

export const TITLE_POSITION_LABELS: Readonly<Record<TitlePosition, string>> = { top: 'At the top', bottom: 'At the bottom' };

/**
 * Where a tile's content goes in its room (tile-layout.md TL-2, TL-3): a value tile's number, a
 * light's or a switch's icon. It anchors the content, it does not shrink it; `middle-center` is
 * how they were drawn before.
 */
export const CONTENT_POSITIONS = [
    'top-left', 'top-center', 'top-right',
    'middle-left', 'middle-center', 'middle-right',
    'bottom-left', 'bottom-center', 'bottom-right',
] as const;
export type ContentPosition = (typeof CONTENT_POSITIONS)[number];

export const CONTENT_POSITION_LABELS: Readonly<Record<ContentPosition, string>> = {
    'top-left': 'Top left',
    'top-center': 'Top middle',
    'top-right': 'Top right',
    'middle-left': 'Middle left',
    'middle-center': 'Middle',
    'middle-right': 'Middle right',
    'bottom-left': 'Bottom left',
    'bottom-center': 'Bottom middle',
    'bottom-right': 'Bottom right',
};

/** A content position's two parts: across and up and down. */
export function contentAnchor(position: ContentPosition) : { horizontal: Alignment; vertical: 'top' | 'middle' | 'bottom' } {
    const [vertical, horizontal] = position.split('-') as ['top' | 'middle' | 'bottom', Alignment];

    return { vertical, horizontal };
}

/**
 * A tile's style (dashboard-editor spec §5.9, TS-1; T-2, T-3): each property left out takes the
 * dashboard's (`tileStyle`, TS-2), and that left out the default (@tilez/tiles `DEFAULT_TILE_STYLE`).
 * Sizes are in CSS pixels. A tile type's own colors (a light's on and off, a value's color) win
 * over the text color (T-3).
 */
export const TileStyleSchema = z.object({
    background: ColorOrNoneSchema.optional().meta(about('Background', undefined, 'color')),
    padding: SizeSchema.optional().meta(about('Padding', 'room inside the tile, in pixels')),
    radius: SizeSchema.optional().meta(about('Corner radius', 'in pixels')),
    border: ColorOrNoneSchema.optional().meta(about('Border', undefined, 'color')),
    borderWidth: SizeSchema.optional().meta(about('Border width', 'in pixels')),
    title: ColorSchema.optional().meta(about('Title color', 'the title and its icon', 'color')),
    titleHeight: SizeSchema.optional().meta(about('Title height', 'in pixels')),
    titleBackground: ColorOrNoneSchema.optional().meta(about('Title background', 'out to the edges of the tile', 'color')),
    /** The title in capitals, as the legacy tiles had it (TS-8, the owner); false: as typed. */
    titleUppercase: z.boolean().optional().meta(about('Title in capitals')),
    /** Where the title goes across its row (TS-14): centered, as the legacy tiles had it, when left out. */
    titleAlign: z.enum(ALIGNMENTS).optional().meta({ ...about('Title alignment', 'across its row'), 'x-labels': ALIGNMENT_LABELS }),
    /** Above the content, as the legacy tiles had it, when left out; or below it (tile-layout.md TL-1). */
    titlePosition: z.enum(TITLE_POSITIONS).optional().meta({ ...about('Title position', 'above or below the content'), 'x-labels': TITLE_POSITION_LABELS }),
    /**
     * Where the content goes in its room (TL-2, TL-3): a value tile's number, a light's or a switch's
     * icon; anchored, not made smaller. Left out: as before, a value tile's `valueAlign` across.
     */
    contentPosition: z.enum(CONTENT_POSITIONS).optional().meta({ ...about('Content position', 'a value tile\'s number, a light\'s or a switch\'s icon: where it goes in the tile'), 'x-labels': CONTENT_POSITION_LABELS }),
    /** The content's room in percent of the tile's, at its position (TL-4); left out, it fills it. */
    contentSize: z.number().min(10).max(100).optional().meta(about('Content size', 'in percent of the room it has; empty: it fills it')),
    text: ColorSchema.optional().meta(about('Text color', 'where the tile has no color of its own for it', 'color')),
    /** How a gauge is drawn (gauge-styles spec): a tile's own over the dashboard's over `ticks`. */
    gaugeStyle: GaugeStyleSchema.optional().meta(about('Gauge style', 'how a gauge or dial is drawn')),
    /** Where a value tile's number and its unit go across the tile (TS-15); a gauge stays in the middle. `contentPosition` over it, where set (TL-6). */
    valueAlign: z.enum(ALIGNMENTS).optional().meta({ ...about('Value alignment', 'a value tile\'s number and its unit; a gauge stays in the middle'), 'x-labels': ALIGNMENT_LABELS }),
    /** A value tile's caption (SR-8, SR-9): its text's height in percent of the title height, 60 by default. */
    captionSize: z.number().min(10).max(400).optional().meta(about('Caption size', 'in percent of the title height')),
    /** Gray by default (SR-9). */
    captionColor: ColorSchema.optional().meta(about('Caption color', undefined, 'color')),
    /** Lined up as the number when left out (SR-9); centered under a gauge. */
    captionAlign: z.enum(ALIGNMENTS).optional().meta({ ...about('Caption alignment', 'as the value when left out'), 'x-labels': ALIGNMENT_LABELS }),
    /** Where the tile's icon is drawn, over everything and apart from the title (TS-10, issue #21). */
    iconPosition: z.enum(ICON_POSITIONS).optional().meta({
        ...about('Icon position', 'a corner, or the middle of the top or bottom edge; over the title and the content'),
        'x-labels': ICON_POSITION_LABELS,
    }),
    /** The icon's square, or its background's where it has one (TS-11). */
    iconSize: SizeSchema.optional().meta(about('Icon size', 'in pixels; with a background, the size of the background')),
    /** The title's color when left out (TS-11). */
    iconColor: ColorSchema.optional().meta(about('Icon color', 'the title\'s when left out', 'color')),
    iconBackground: ColorOrNoneSchema.optional().meta(about('Icon background', undefined, 'color')),
    iconRadius: SizeSchema.optional().meta(about('Icon corner radius', 'of its background, in pixels; half the icon size makes a circle')),
    /** Room between the icon and the tile's edges, beyond the tile's padding (TS-13). */
    iconMargin: SizeSchema.optional().meta(about('Icon margin', 'room between it and the tile\'s edges, beyond the padding, in pixels')),
    /** The tile's background, border and shadow shown, true by default; false hides them as set, for a tile laid over others (DS-8). */
    showBackground: z.boolean().optional().meta(about('Background, border and shadow', 'off: none of them, whatever they are set to; for a tile laid over others')),
    /** A drop shadow outside the tile's box (issue #35, DS-5): off by default; the other four ready when it is on. */
    shadow: z.boolean().optional().meta(about('Shadow')),
    shadowColor: ColorSchema.optional().meta(about('Shadow color', 'with its opacity: #aarrggbb', 'color')),
    shadowX: z.number().optional().meta(about('Shadow right', 'in pixels; below 0 to the left')),
    shadowY: z.number().optional().meta(about('Shadow down', 'in pixels; below 0 upwards')),
    shadowBlur: SizeSchema.optional().meta(about('Shadow blur', 'in pixels')),
});

export type TileStyle = z.infer<typeof TileStyleSchema>;

/** The tile shapes a style can be made for (tile-styles.md TY-10); a style without one suits any. */
export const STYLE_SHAPES = ['wide', 'square', 'tall'] as const;
export type StyleShape = (typeof STYLE_SHAPES)[number];

/** Each shape's width over its height, on the screen. */
export const STYLE_SHAPE_RATIOS: Readonly<Record<StyleShape, number>> = { wide: 2, square: 1, tall: 0.5 };

/** The shape nearest to a tile `ratio` times as wide as high: the halfway points are √2 and 1/√2. */
export function nearestStyleShape(ratio: number) : StyleShape {
    if (ratio >= Math.SQRT2) {
        return 'wide';
    }

    return ratio <= Math.SQRT1_2 ? 'tall' : 'square';
}



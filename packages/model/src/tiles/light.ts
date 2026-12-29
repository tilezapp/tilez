import { z } from 'zod';
import { SourceRefSchema, about, essential, icon, sourceOf } from '../schema_fields.ts';
import { ColorOrNoneSchema, TileStyleSchema } from '../tile_style.ts';

/** In a light's style when on, its background may be the light's own color (tile-layout.md TL-5). */
export const LIGHT_COLOR = 'light';

/** A light's tile style when on: a tile style whose background may also be `light`, the color the bulb has. */
const LightOnStyleSchema = TileStyleSchema.extend({
    background: z.union([ColorOrNoneSchema, z.literal(LIGHT_COLOR)]).optional().meta(about('Background', 'a color, none, or light: the color the bulb has', 'color')),
});

/**
 * A light (legacy `LightTile`; docs/specs/light-tile.md): its source is the device, its whole state
 * where the driver gives it (the light role's record: on, level, white tone, color); a tap switches it on or off,
 * a hold opens its card. The icon, by its legacy or Font Awesome name, is in the light's color
 * while it is on and gray while it is off.
 */
export const LightOptionsSchema = z.object({
    // A light: the device whole, as its role's record (device-roles.md DR-4); or only its on/off or level.
    source: sourceOf(SourceRefSchema, { gives: ['light', 'onOff', 'level'], sends: true, label: 'Light' }),
    // `controls` (a button that opened the card) is gone: the level chip does it (light-tile.md LT-10); files that have it still read.
    icon: essential(icon('Icon', 'lightbulb')),
    /** The tile's style while the light is on and off, over its own, as a switch's (tile-layout.md TL-5). */
    onStyle: LightOnStyleSchema.optional().meta(about('Tile style when on', 'How the tile looks while the light is on. The background can take the light\'s color.', 'tile-style')),
    offStyle: TileStyleSchema.optional().meta(about('Tile style when off', 'How the tile looks while the light is off, or not known yet.', 'tile-style')),
});

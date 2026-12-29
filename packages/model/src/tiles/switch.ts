import { z } from 'zod';
import { ColorSchema, SourceRefSchema, about, essential, icon, sourceOf } from '../schema_fields.ts';
import { TileStyleSchema } from '../tile_style.ts';
import { LOOK_DEFAULTS } from '../style_defaults.ts';

/**
 * A switch (legacy `SwitchTile`): like a light, on or off from its source and switched by a tap,
 * shown by an icon for each state in a color for each (legacy `OnOffTileOptions`). It never dims
 * (the owner, 2026-10-15). A tile style for each state goes over the tile's own (tiles spec SW-1).
 */
export const SwitchOptionsSchema = z.object({
    source: sourceOf(SourceRefSchema, { gives: ['onOff'], sends: true, label: 'Data source' }),
    onIcon: essential(icon('Icon when on', 'toggle-large-on')),
    offIcon: essential(icon('Icon when off', 'toggle-large-off')),
    onColor: ColorSchema.default(LOOK_DEFAULTS.switch.onColor).meta(about('Color when on', undefined, 'color')),
    offColor: ColorSchema.default(LOOK_DEFAULTS.switch.offColor).meta(about('Color when off', undefined, 'color')),
    onStyle: TileStyleSchema.optional().meta(about('Tile style when on', 'How the tile looks while it is on.', 'tile-style')),
    offStyle: TileStyleSchema.optional().meta(about('Tile style when off', 'How the tile looks while it is off, or not known yet.', 'tile-style')),
});

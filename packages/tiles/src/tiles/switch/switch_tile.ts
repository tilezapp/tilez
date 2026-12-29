import type { ContentPosition, TileOf, TileStyle } from '@tilez/model';
import { anchoredBox } from '../../elements/content_place.ts';
import type { IconDefinition } from '../../elements/icon.ts';
import { iconElement, type LayoutElement } from '../../elements/layout_elements.ts';

/**
 * The legacy `switch` tile (`SwitchTile.cs`, `SwitchTileView.xaml`): an icon for each state in a
 * color for each, by default a toggle, yellow when on and gray when off; a tap switches it, as a
 * light. The state is not known before the first reading: then it shows as off, as the legacy
 * tile did.
 */

export type SwitchTile = TileOf<'switch'>;

export interface SwitchLook {
    icon: IconDefinition | undefined;
    color: string;
    /** The state's tile style (SW-1), over the tile's own. */
    style: TileStyle | undefined;
}

export function switchTileLook(tile: SwitchTile, on: boolean | null, icons: { on: IconDefinition | undefined; off: IconDefinition | undefined }) : SwitchLook {
    const { options } = tile;

    return on === true ? { icon: icons.on, color: options.onColor, style: options.onStyle } : { icon: icons.off, color: options.offColor, style: options.offStyle };
}

/** The state's icon, at the tile style's content position (tile-layout.md TL-2); centered where it has none. */
export function switchTileElements(look: SwitchLook, position?: ContentPosition) : LayoutElement[] {
    const { constraints, align, valign } = anchoredBox(position, 'parent.width*0.8', 'parent.height*0.8');

    return [iconElement(constraints, look.icon, look.color, { fill: true, align, valign })];
}

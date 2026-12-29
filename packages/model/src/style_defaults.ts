import { z } from 'zod';
import defaults from '../styles/defaults.json' with { type: 'json' };
import { ColorSchema } from './schema_fields.ts';
import { TileStyleSchema, type TileStyle } from './tile_style.ts';

// The base style defaults (style-templates spec SY-1 to SY-3): what a dashboard means where it
// leaves a style value out, read from `styles/defaults.json`, which is shaped as a dashboard (its
// `background`, `grid`, `tileStyle`, and per tile type the defaults of options that set how it looks, as a tile's
// `options`). Saved dashboards depend on them, since saving leaves out a value equal to its default:
// a change there changes the look of every dashboard that left that value out. New looks are
// templates, not new defaults.

/**
 * The properties whose default is another property's, or the tile type's own drawing: the text (each
 * type's own), the icon's color (the title's), the caption's alignment (the value's), the content's
 * position and size (as each type drew it before; a value tile's `valueAlign` across, tile-layout.md TL-6).
 */
type FollowingProperty = 'text' | 'iconColor' | 'captionAlign' | 'contentPosition' | 'contentSize';

/** The default tile style: every property but those that follow another's. */
export type BaseTileStyle = { readonly [K in Exclude<keyof TileStyle, FollowingProperty>]-?: NonNullable<TileStyle[K]> };

const FOLLOWING: readonly string[] = ['text', 'iconColor', 'captionAlign', 'contentPosition', 'contentSize'] satisfies readonly FollowingProperty[];

const DefaultsSchema = z.object({
    background: ColorSchema,
    grid: z.object({ margin: z.number().min(0), spacing: z.number().min(0) }),
    tileStyle: TileStyleSchema,
});

function read() : { background: string; grid: { margin: number; spacing: number }; tileStyle: BaseTileStyle } {
    const parsed = DefaultsSchema.parse(defaults);
    const missing = Object.keys(TileStyleSchema.shape).filter((key) => !FOLLOWING.includes(key) && parsed.tileStyle[key as keyof TileStyle] === undefined);

    if (missing.length > 0) {
        throw new Error(`styles/defaults.json: the tile style has no ${missing.join(', ')}`);
    }

    // Every property but the following ones is there: checked just above.
    return { background: parsed.background, grid: parsed.grid, tileStyle: parsed.tileStyle as BaseTileStyle };
}

/** The dashboard's background, the spacing of its grid, and the tile style, where a dashboard leaves them out. */
export const STYLE_DEFAULTS = read();

/**
 * The defaults of options that set how a tile looks, per tile type, nested as a tile's options (`LOOK_DEFAULTS.switch.onColor`):
 * the schemas' defaults. A test checks each against its type's schema.
 */
export const LOOK_DEFAULTS = defaults.tileOptions;

/** A default from the file that must be one of the choices a schema allows; it fails at once where it is not. */
export function choiceOf<const T extends readonly string[]>(choices: T, value: string) : T[number] {
    if (!choices.includes(value)) {
        throw new Error(`styles/defaults.json: "${value}" is not one of ${choices.join(', ')}`);
    }

    // One of the choices: checked just above.
    return value as T[number];
}

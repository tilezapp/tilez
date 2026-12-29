import { z } from 'zod';
import { StylePresetSchema, TILE_OPTIONS_SCHEMAS, tileOptionsJsonSchema, type ScreenTile, type StyleEntry, type StylePreset } from './dashboard.ts';
import { about, isBoundSchema } from './schema_fields.ts';
import { TILE_STYLE_FILES } from './style_files.ts';

// Styles to pick for a tile (tile-styles.md): each for one tile type, a tile style and values for
// that type's options (TY-1, TY-2); a dashboard's own are in its list (`style_list.ts`, TY-11). A
// style may set any option but those that belong to the device the tile reads: a data source's
// name, a command or what it sends, a credential. Which those are comes from the options' schemas
// (`isBoundSchema`), so that a new tile type needs no list here.

type TileType = keyof typeof TILE_OPTIONS_SCHEMAS;

/** The types a built-in style may be for: every tile type, and a group. */
const STYLE_TYPES = [...StylePresetSchema.shape.type.options, 'group'] as const;

/**
 * A built-in style's file, `styles/tiles/<id>.json` (style-templates spec SY-5; the owner,
 * 2026-11-09): a `tileStyles` entry's name, shape, tile style and options, with its place in the
 * list (`order`, lowest first) and the types it is for (`types`; every type and groups where it
 * has none). Options belong to one type, so a style setting any is for exactly one.
 */
export const BuiltInStyleFileSchema = StylePresetSchema.omit({ type: true }).extend({
    order: z.number().meta(about('Order', 'its place in the list, lowest first, then by name')),
    types: z.array(z.enum(STYLE_TYPES)).min(1).optional().meta(about('Tile types', 'the types it is offered for, group included; every type and groups when left out')),
});

/** A built-in style: an id for `styleName` (TY-8), its file's name, beside its name; for `types`, or every type and groups. */
export interface BuiltInStyle extends Omit<StylePreset, 'type'> {
    readonly id: string;
    readonly order: number;
    readonly types: readonly ScreenTile['type'][] | undefined;
}

/** A style offered for a tile, a group's too: for its type, an id where it is a built-in one (TY-8). */
export type OfferedStyle = Omit<StylePreset, 'type'> & { readonly type: ScreenTile['type']; readonly id?: string };

/** What a style file's id may be: its file's name, lower-case letters, digits and dashes (SY-5, SY-12). */
export const STYLE_FILE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A tile style read from its file (`styles/tiles/<id>.json`, or one of the library's, SY-10): it
 * fails, naming the file (`where`), where the file is not one, or where it sets an option a style
 * may not set (TY-2).
 */
export function readTileStyleFile({ id, file }: { id: string; file: unknown }, where = 'styles/tiles') : BuiltInStyle {
    const parsed = BuiltInStyleFileSchema.safeParse(file);

    if (!STYLE_FILE_ID.test(id)) {
        throw new Error(`${where}/${id}.json: the name may have lower-case letters, digits and dashes only`);
    }

    if (!parsed.success) {
        throw new Error(`${where}/${id}.json: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
    }

    const { types, ...style } = parsed.data;

    if (Object.keys(style.options).length > 0) {
        const type = types?.length === 1 ? types[0] : undefined;

        if (type === undefined || type === 'group') {
            throw new Error(`${where}/${id}.json: it sets options, so it must be for one tile type ("types": ["value"])`);
        }

        const problems = styleOptionProblems(type, style.options);

        if (problems.length > 0) {
            throw new Error(`${where}/${id}.json: ${problems.join('; ')}`);
        }
    }

    return { id, ...style, types };
}

const isFor = (style: BuiltInStyle, type: ScreenTile['type']) : boolean => style.types === undefined || style.types.includes(type);

/** An option of a tile type that a style may set: where it is in the options, and its default, where it has one. */
export interface StyleOption {
    readonly path: readonly string[];
    readonly default?: unknown;
    /** Whether the objects on its way may be made where a tile has none: not inside a part, nor in one with required fields. */
    readonly makesWay: boolean;
}

/** An optional part of a tile type a style may add or take away (TY-2): where it is, and what a new one starts as. */
export interface StylePart {
    readonly path: readonly string[];
    readonly start: Readonly<Record<string, unknown>>;
}

const isObject = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

interface Marks {
    readonly options: StyleOption[];
    readonly bound: (readonly string[])[];
    readonly parts: StylePart[];
}

const marksCache = new Map<TileType, Marks>();

/**
 * The options of a tile type a style may set, those it may not, and the parts it may add or take
 * away (TY-2), from its options' schema. Objects are walked, in each way of a type set up two ways
 * (a thermostat's) too; a value, a list or a choice of values is one option. An option that is one
 * way's and another's where it is bound counts as bound.
 */
function marksOf(type: TileType) : Marks {
    const cached = marksCache.get(type);
    if (cached) {
        return cached;
    }

    const options = new Map<string, StyleOption>();
    const bound = new Map<string, readonly string[]>();
    const parts = new Map<string, StylePart>();
    const variantsOf = (schema: Record<string, unknown>) : Record<string, unknown>[] => [...(Array.isArray(schema.anyOf) ? schema.anyOf : []), ...(Array.isArray(schema.oneOf) ? schema.oneOf : [])].filter(isObject);
    const walk = (schema: unknown, path: string[], makesWay: boolean) : void => {
        if (!isObject(schema)) {
            return;
        }

        const variants = variantsOf(schema);
        const isPart = isObject(schema['x-part']);

        if (isPart) {
            parts.set(path.join('.'), { path, start: schema['x-part'] as Record<string, unknown> });
        }

        if (isObject(schema.properties) || variants.some((variant) => isObject(variant.properties))) {
            const required = Array.isArray(schema.required) && schema.required.length > 0;
            const inner = path.length === 0 || (makesWay && !isPart && !required);

            for (const [name, property] of Object.entries(isObject(schema.properties) ? schema.properties : {})) {
                walk(property, [...path, name], inner);
            }

            for (const variant of variants) {
                walk(variant, path, path.length === 0 ? true : inner);
            }

            return;
        }

        if (path.length === 0) {
            return;
        }

        const key = path.join('.');

        if (isBoundSchema(schema)) {
            bound.set(key, path);
        } else if (!options.has(key)) {
            options.set(key, { path, makesWay, ...('default' in schema ? { default: schema.default } : {}) });
        }
    };
    walk(tileOptionsJsonSchema(type), [], true);

    const marks = {
        options: [...options.entries()].filter(([key]) => !bound.has(key)).map(([, option]) => option),
        bound: [...bound.values()],
        parts: [...parts.values()],
    };
    marksCache.set(type, marks);

    return marks;
}

/** The options of a tile type a style may set (TY-2): all but those that name a data source, a command or a credential. */
export function styleOptions(type: TileType) : StyleOption[] {
    return marksOf(type).options;
}

/** The options of a tile type a style may not set (TY-2), by their paths: data sources' names, commands and what they send, credentials. */
export function boundOptions(type: TileType) : (readonly string[])[] {
    return marksOf(type).bound;
}

/** The parts of a tile type a style may add or take away (TY-2): a value tile's gauge and sparkline. */
export function styleParts(type: TileType) : StylePart[] {
    return marksOf(type).parts;
}

/**
 * What is wrong with `options` as a style's for a tile of `type` (TY-2), one message per option:
 * one a style may not set, or one the type does not have. Empty where nothing is.
 */
export function styleOptionProblems(type: TileType, options: Record<string, unknown>) : string[] {
    const settable = new Set(styleOptions(type).map((option) => option.path.join('.')));
    const bound = new Set(boundOptions(type).map((path) => path.join('.')));
    const parts = new Set(styleParts(type).map((each) => each.path.join('.')));
    const problems: string[] = [];
    const check = (value: unknown, path: string[]) : void => {
        const key = path.join('.');

        if (settable.has(key)) {
            return;
        }

        if (bound.has(key)) {
            problems.push(`options.${key} names a data source, a command or a credential: a style can't set it`);
            return;
        }

        const isWay = [...settable, ...parts].some((each) => each.startsWith(`${key}.`));

        if (parts.has(key) && value === null) {
            return;
        }

        if (isWay && isObject(value)) {
            for (const [name, inner] of Object.entries(value)) {
                check(inner, [...path, name]);
            }

            return;
        }

        problems.push(`options.${key} is not an option of a ${type} tile`);
    };

    for (const [name, value] of Object.entries(options)) {
        check(value, [name]);
    }

    return problems;
}

/** Whether `name` is taken by a built-in style for `type`, by its name or its id, in any case (TY-9): a style of the user's own may not have it. */
export function isBuiltInStyleName(type: ScreenTile['type'], name: string) : boolean {
    const wanted = name.trim().toLowerCase();

    return BUILT_IN_STYLES.some((style) => isFor(style, type) && (style.name.toLowerCase() === wanted || style.id === wanted));
}

/**
 * The styles offered for a tile of `type` (TY-1), a group's too: the built-in ones for it, in their
 * order, then the dashboard's named ones for it (TY-11) or for every type; each for `type`. A
 * built-in style the dashboard has (it was picked, TY-13) is offered as the dashboard has it, in
 * its place, with its id.
 */
export function stylePresetsFor(type: ScreenTile['type'], list: readonly StyleEntry[] = []) : OfferedStyle[] {
    const named = list.filter((entry): entry is StyleEntry & { name: string } => entry.name !== undefined && (entry.type === undefined || entry.type === type));
    const asOffered = (entry: StyleEntry & { name: string }) : OfferedStyle => ({ name: entry.name, type, ...(entry.shape ? { shape: entry.shape } : {}), style: entry.style, options: entry.options });
    const sameName = (a: string, b: string) : boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
    const builtIn = stylesFor(BUILT_IN_STYLES, type).map((style) => {
        const own = named.find((entry) => sameName(entry.name, style.name));

        return own ? { ...asOffered(own), ...(style.id ? { id: style.id } : {}) } : style;
    });

    return [...builtIn, ...named.filter((entry) => !builtIn.some((style) => sameName(style.name, entry.name))).map(asOffered)];
}

/** Of `styles` (the built-in ones, or the library's, SY-11), those for a tile of `type`, in their order, each for `type`. */
export function stylesFor(styles: readonly BuiltInStyle[], type: ScreenTile['type']) : OfferedStyle[] {
    return styles.filter((style) => isFor(style, type)).map(({ order: _order, types: _types, ...style }) => ({ ...style, type }));
}

/**
 * The built-in styles (TY-4; style-templates spec SY-5), after "The dashboard's style", which is no
 * style (`undefined`): every file in `styles/tiles/`, found by the build, in their `order` (then
 * by name). Adding one is adding its file (the owner, 2026-11-09); why each looks as it does, and
 * what a file holds: `styles/README.md`.
 */
export const BUILT_IN_STYLES: readonly BuiltInStyle[] = TILE_STYLE_FILES.map((each) => readTileStyleFile(each)).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

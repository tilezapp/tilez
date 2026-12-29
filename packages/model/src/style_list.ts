import { z } from 'zod';
import { deepEqual } from '@tilez/util';
import { StyleEntrySchema, TILE_OPTIONS_SCHEMAS, tileOptionsJsonSchema, type Dashboard, type ScreenTile, type StyleEntry, type TileStyle } from './dashboard.ts';
import { styleOptionProblems, styleOptions, styleParts, type OfferedStyle } from './style_presets.ts';
import { TileStyleSchema } from './tile_style.ts';

// A dashboard's one list of styles (tile-styles.md TY-11 to TY-15): defaults for every tile, for
// a type's tiles, and named styles to pick, applied top to bottom, then a tile's own values.
//
// A tile in memory holds its options as it is drawn: the list's values under its own, the
// schema's defaults under both. Its own values are what differs from what the list and the
// defaults give it (`ownOptions`): that is what the file keeps, and what stays when the list
// changes (`withTileStyles`). Its tile style is its own only, resolved when drawn
// (`inheritedTileStyle` under it).

type TileType = keyof typeof TILE_OPTIONS_SCHEMAS;
type Json = Record<string, unknown>;
type StyleList = readonly StyleEntry[] | undefined;

/** A tile as far as the list is concerned: its type and the named style it has. */
interface Styled {
    readonly type: ScreenTile['type'];
    readonly styleName?: string | undefined;
}

const isObject = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const copy = <T>(value: T) : T => JSON.parse(JSON.stringify(value)) as T;
const hasOptions = (type: ScreenTile['type']) : type is TileType => type !== 'group' && Object.hasOwn(TILE_OPTIONS_SCHEMAS, type);
const nameKey = (name: string) : string => name.trim().toLowerCase();
const optionsOf = (tile: ScreenTile) : Json => ('options' in tile && isObject(tile.options) ? tile.options : {});

/** What is wrong with a dashboard's list (TY-11), one message per problem; empty where nothing is. */
export function styleEntryProblems(list: StyleList) : string[] {
    const problems: string[] = [];
    const named = new Set<string>();

    for (const [index, entry] of (list ?? []).entries()) {
        const where = `tileStyles[${index}]${entry.name ? ` ("${entry.name}")` : ''}`;
        const hasAny = Object.keys(entry.options).length > 0;

        if (entry.shape !== undefined && entry.name === undefined) {
            problems.push(`${where}.shape: only a named style has a shape`);
        }

        if (hasAny && (entry.type === undefined || entry.type === 'group')) {
            problems.push(`${where}.options: options belong to one tile type: give it a "type"`);
        } else if (hasAny && entry.type !== undefined && hasOptions(entry.type)) {
            problems.push(...styleOptionProblems(entry.type, entry.options).map((problem) => `${where}: ${problem}`));
        }

        if (entry.name !== undefined) {
            const key = `${entry.type ?? ''}\n${nameKey(entry.name)}`;

            if (named.has(key)) {
                problems.push(`${where}.name: a style "${entry.name}" ${entry.type ? `for ${entry.type} tiles ` : 'for every type '}is there already`);
            }

            named.add(key);
        }
    }

    return problems;
}

/** The named style `name` for a tile of `type`: one for its type, else one for every type (TY-11). */
export function namedStyle(list: StyleList, type: ScreenTile['type'], name: string | undefined) : StyleEntry | undefined {
    if (name === undefined) {
        return undefined;
    }

    const named = (list ?? []).filter((entry) => entry.name !== undefined && nameKey(entry.name) === nameKey(name));

    return named.find((entry) => entry.type === type) ?? named.find((entry) => entry.type === undefined);
}

/** The entries that apply to a tile, in the list's order (TY-12): the defaults for it, and its named style. */
export function entriesFor(list: StyleList, tile: Styled) : StyleEntry[] {
    const named = namedStyle(list, tile.type, tile.styleName);

    return (list ?? []).filter((entry) => entry === named || (entry.name === undefined && (entry.type === undefined || entry.type === tile.type)));
}

/** The tile style a tile has from the list, under its own (TY-12): each entry's over the ones before. */
export function inheritedTileStyle(list: StyleList, tile: Styled) : TileStyle {
    const style: Record<string, unknown> = {};

    for (const entry of entriesFor(list, tile)) {
        for (const [key, value] of Object.entries(entry.style)) {
            if (value !== undefined) {
                style[key] = value;
            }
        }
    }

    return style as TileStyle;
}

/** The value at `path` in `root`; undefined where a step is missing. */
function valueAt(root: unknown, path: readonly string[]) : unknown {
    let value = root;
    for (const step of path) {
        if (!isObject(value)) {
            return undefined;
        }
        value = value[step];
    }

    return value;
}

/** The object holding the value at `path`, made on the way where `make`; undefined where it is not there. */
function parentAt(root: Json, path: readonly string[], make: boolean) : Json | undefined {
    let parent = root;
    for (const step of path.slice(0, -1)) {
        if (!isObject(parent[step])) {
            if (!make) {
                return undefined;
            }
            parent[step] = {};
        }
        parent = parent[step] as Json;
    }

    return parent;
}

/** The objects of `value`, without its values: where a tile has a part or a sub-object of its own. */
function skeletonOf(value: unknown) : Json {
    const skeleton: Json = {};
    for (const [key, item] of Object.entries(isObject(value) ? value : {})) {
        if (isObject(item)) {
            skeleton[key] = skeletonOf(item);
        }
    }

    return skeleton;
}

/**
 * `target` with an entry's options set (TY-2, TY-12): `null` takes a value away, so that what is
 * under it shows, a part (a gauge) too; a part given as an object is added where the tile has none
 * (the owner, 2026-11-10: every entry builds the tile's base, named or not; QY-5). What a style
 * may not set, and what the type does not have, is not used.
 */
function setEntryOptions(type: TileType, target: Json, given: Json) : void {
    for (const part of styleParts(type)) {
        const parent = parentAt(target, part.path, false);
        const wanted = valueAt(given, part.path);
        const key = part.path[part.path.length - 1] as string;

        if (!parent) {
            continue;
        }

        if (wanted === null) {
            delete parent[key];
        } else if (isObject(wanted) && !isObject(parent[key])) {
            parent[key] = Object.fromEntries(Object.entries(part.start).map(([name, start]) => [name, copy(wanted[name] ?? start)]));
        }
    }

    for (const option of styleOptions(type)) {
        const value = valueAt(given, option.path);
        if (value === undefined) {
            continue;
        }

        const parent = parentAt(target, option.path, option.makesWay);
        if (!parent) {
            continue;
        }

        const key = option.path[option.path.length - 1] as string;
        if (value === null) {
            delete parent[key];
        } else {
            parent[key] = copy(value);
        }
    }
}

/**
 * What the list gives a tile's options (TY-12), as a file writes options: only what it sets, in
 * the sub-objects `own` has, and the parts the entries add.
 */
function inheritedOptions(list: StyleList, type: TileType, styleName: string | undefined, own: unknown) : Json {
    const options = skeletonOf(own);

    for (const entry of entriesFor(list, { type, styleName })) {
        if (entry.type === type) {
            setEntryOptions(type, options, entry.options);
        }
    }

    return options;
}

/** `over` on `base`, value by value; a list is one value, and `null` takes away what `base` has there (TY-12). */
function merged(base: Json, over: Json) : Json {
    const result: Json = copy(base);
    for (const [key, value] of Object.entries(over)) {
        if (value === null) {
            delete result[key];
        } else {
            result[key] = isObject(value) && isObject(result[key]) ? merged(result[key] as Json, value) : withoutNulls(value);
        }
    }

    return result;
}

/** `over` on `base`, value by value, its `null`s kept: entries of one kind put together, as written. */
function overlaid(base: Json, over: Json) : Json {
    const result: Json = copy(base);
    for (const [key, value] of Object.entries(over)) {
        result[key] = isObject(value) && isObject(result[key]) ? overlaid(result[key] as Json, value) : copy(value);
    }

    return result;
}

/** A copy of `value` without the `null`s in its objects: under them is nothing to take away. */
function withoutNulls(value: unknown) : unknown {
    if (Array.isArray(value)) {
        return copy(value);
    }

    return isObject(value) ? merged({}, value) : value;
}

/** A tile's options as a file has them (`own`), with what the list gives under them: still to be parsed, for the schema's defaults. */
export function optionsWithStyles(list: StyleList, type: TileType, styleName: string | undefined, own: unknown) : Json {
    return merged(inheritedOptions(list, type, styleName, own), isObject(own) ? own : {});
}

/** A tile's options with what the list gives under `own`, parsed; undefined where they do not parse. */
function resolvedOptions(list: StyleList, type: TileType, styleName: string | undefined, own: unknown) : Json | undefined {
    const parsed = TILE_OPTIONS_SCHEMAS[type].safeParse(optionsWithStyles(list, type, styleName, own));

    return parsed.success ? (parsed.data as Json) : undefined;
}

/**
 * A dashboard file's JSON with each tile's options as the list gives them under the tile's own,
 * before the schema reads it (TY-12): the file keeps a tile's own values only. A list that is not
 * one leaves the file as it is, for the schema to say why.
 */
export function withStyledOptions(json: Json) : Json {
    const list = z.array(StyleEntrySchema).safeParse(json.tileStyles ?? []);
    // An empty list still goes through: a tile's own `null`s are taken out.
    if (!list.success || !Array.isArray(json.screens)) {
        return json;
    }

    const styled = (tile: unknown) : unknown => {
        if (!isObject(tile) || typeof tile.type !== 'string' || !hasOptions(tile.type as ScreenTile['type'])) {
            return tile;
        }

        const styleName = typeof tile.styleName === 'string' ? tile.styleName : undefined;

        return { ...tile, options: optionsWithStyles(list.data, tile.type as TileType, styleName, tile.options) };
    };

    return { ...json, screens: json.screens.map((screen) => (isObject(screen) && Array.isArray(screen.tiles) ? { ...screen, tiles: screen.tiles.map(styled) } : screen)) };
}

/** The object schema of a value: the schema, or of its object variants the one that has all the value's fields (a thermostat's way), else the first. */
function objectSchemaOf(schema: unknown, value: Json) : Json | undefined {
    if (!isObject(schema)) {
        return undefined;
    }
    if (isObject(schema.properties)) {
        return schema;
    }

    const variants = (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : []).filter((variant): variant is Json => isObject(variant) && isObject(variant.properties));

    return variants.find((variant) => Object.keys(value).every((key) => Object.hasOwn(variant.properties as Json, key))) ?? variants[0];
}

/**
 * A value as a file writes it (§5.7): without what equals what is under it, at any depth: the
 * list's value where `inherited` has one, else the schema's default. An object the list gives
 * (`given`) that is left empty goes too. Without a list: without the schema's defaults.
 */
export function withoutInherited(schema: unknown, value: unknown, inherited?: unknown, given?: unknown) : unknown {
    if (Array.isArray(value)) {
        const items = isObject(schema) ? schema.items : undefined;

        return value.map((item) => withoutInherited(items, item));
    }

    const objectSchema = isObject(value) ? objectSchemaOf(schema, value) : undefined;
    if (!isObject(value) || !objectSchema) {
        return value;
    }

    const properties = objectSchema.properties as Json;
    const written: Json = {};
    for (const [key, item] of Object.entries(value)) {
        const property = properties[key];
        const under = isObject(inherited) ? inherited[key] : undefined;
        const givenHere = isObject(given) ? given[key] : undefined;
        const shorter = withoutInherited(property, item, under, givenHere);

        if (isObject(shorter) && Object.keys(shorter).length === 0 && isObject(givenHere)) {
            continue;
        }
        if (under !== undefined && !isObject(under)) {
            if (deepEqual(shorter, under)) {
                continue;
            }
        } else if (isObject(property) && property.default !== undefined && deepEqual(shorter, property.default)) {
            continue;
        }

        written[key] = shorter;
    }

    // What the list gives that the value does not have was taken away: written as `null` (TY-12).
    if (isObject(inherited)) {
        for (const [key, under] of Object.entries(inherited)) {
            if (under !== undefined && value[key] === undefined) {
                written[key] = null;
            }
        }
    }

    return written;
}

/** A tile's own options (TY-12): what differs from what the list and the defaults give it, as the file writes them. */
export function ownOptions(list: StyleList, tile: ScreenTile) : Json {
    if (tile.type === 'group') {
        return {};
    }

    const options = tile.options as Json;
    const inherited = inheritedOptions(list, tile.type, tile.styleName, options);
    const given = inheritedOptions(list, tile.type, tile.styleName, {});

    return withoutInherited(tileOptionsJsonSchema(tile.type), options, inherited, given) as Json;
}

/** `tile` drawn from `list`: its own options (under `before`) with what `list` gives under them, and its style name as `rename` says. */
function restyled(tile: ScreenTile, before: StyleList, list: StyleList, change: { styleName?: string | null; dropped?: readonly (readonly string[])[] } = {}) : ScreenTile {
    const { styleName: _styleName, ...rest } = tile;
    const styleName = change.styleName === null ? undefined : (change.styleName ?? tile.styleName);
    const next = (styleName === undefined ? rest : { ...rest, styleName }) as ScreenTile;

    if (tile.type === 'group') {
        return next;
    }

    const own = ownOptions(before, tile);
    for (const path of change.dropped ?? []) {
        const parent = parentAt(own, path, false);
        if (parent) {
            delete parent[path[path.length - 1] as string];
        }
    }

    const options = resolvedOptions(list, tile.type, styleName, own);

    return (options ? { ...next, options } : next) as ScreenTile;
}

/** The dashboard's tiles through `change`, on every screen. */
function withTiles(dashboard: Dashboard, change: (tile: ScreenTile) => ScreenTile) : Dashboard {
    return { ...dashboard, screens: dashboard.screens.map((screen) => ({ ...screen, tiles: screen.tiles.map(change) })) };
}

/** `dashboard` with `list` as its styles (none left: no list), every tile keeping its own values and drawn from the new list (TY-12). */
export function withTileStyles(dashboard: Dashboard, list: readonly StyleEntry[]) : Dashboard {
    const { tileStyles: before, ...rest } = dashboard;
    const next: Dashboard = list.length > 0 ? { ...rest, tileStyles: [...list] } : rest;

    return withTiles(next, (tile) => restyled(tile, before, list));
}

/** `dashboard` with `tile` in place of the tile of its id. */
export function withTile(dashboard: Dashboard, tile: ScreenTile) : Dashboard {
    return withTiles(dashboard, (each) => (each.id === tile.id ? tile : each));
}

/**
 * The paths of what an entry sets of a tile's options, and of the parts it adds or takes away: a
 * tile's own values there go when it is given the entry, so that the entry shows. A part the tile
 * has of its own stays where the entry adds one, with its own values (its range).
 */
function pathsSetBy(type: TileType, options: Json, own: Json = {}) : string[][] {
    const paths: string[][] = [];
    for (const option of styleOptions(type)) {
        if (valueAt(options, option.path) !== undefined) {
            paths.push([...option.path]);
        }
    }
    for (const part of styleParts(type)) {
        const wanted = valueAt(options, part.path);

        if (wanted === null || (isObject(wanted) && valueAt(own, part.path) === null)) {
            paths.push([...part.path]);
        }
    }

    return paths;
}

/** The entry a style picked from the app's or the library's becomes in a dashboard's list (TY-13, QY-6): for every type where it sets no options. */
export function entryOf(style: OfferedStyle) : StyleEntry {
    const hasAny = Object.keys(style.options).length > 0;

    return {
        name: style.name,
        ...(hasAny ? { type: style.type } : {}),
        ...(style.shape ? { shape: style.shape } : {}),
        style: copy(style.style),
        options: copy(style.options),
    } as StyleEntry;
}

/**
 * `tile` given the style `style` (TY-13), and the list with it: a style picked from the app's or
 * the library's is added to the list first, unless the list has one of its name. The tile's own
 * tile style goes, and its own options that the style sets, so that the style shows. `undefined`
 * is "The dashboard's style": the tile's style name and own tile style go, and its own options
 * that the defaults for its type set.
 */
export function pickStyle(list: StyleList, tile: ScreenTile, style: OfferedStyle | undefined) : { list: StyleEntry[]; tile: ScreenTile } {
    const current = [...(list ?? [])];
    const { style: _own, ...plain } = tile;
    const withoutOwnStyle = plain as ScreenTile;

    if (!style) {
        const defaults = current.filter((entry) => entry.name === undefined && entry.type === tile.type);
        const own = ownOptions(current, tile);
        const dropped = hasOptions(tile.type) ? defaults.flatMap((entry) => pathsSetBy(tile.type as TileType, entry.options, own)) : [];

        return { list: current, tile: restyled({ ...withoutOwnStyle, styleName: tile.styleName } as ScreenTile, current, current, { styleName: null, dropped }) };
    }

    const entry = namedStyle(current, tile.type, style.name) ?? entryOf(style);
    const next = current.includes(entry) ? current : [...current, entry];
    const dropped = hasOptions(tile.type) && entry.type === tile.type ? pathsSetBy(tile.type, entry.options, ownOptions(current, tile)) : [];

    return { list: next, tile: restyled(withoutOwnStyle, current, next, { styleName: entry.name ?? null, dropped }) };
}

/** The parts of `tile` that picking `style` takes away (TY-3), by name: `gauge`, `sparkline`. */
export function partsRemovedBy(list: StyleList, tile: ScreenTile, style: OfferedStyle | undefined) : string[] {
    if (tile.type === 'group') {
        return [];
    }

    const after = pickStyle(list, tile, style).tile as ScreenTile & { options: Json };

    return styleParts(tile.type).filter((part) => isObject(valueAt(tile.options, part.path)) && !isObject(valueAt(after.options, part.path))).map((part) => part.path.join('.'));
}

/** Whether picking `style` replaces what `tile` has of its own (TY-13): its own tile style, or an own option it changes. */
export function replacesOwn(list: StyleList, tile: ScreenTile, style: OfferedStyle | undefined) : boolean {
    if (tile.style !== undefined && Object.values(tile.style).some((value) => value !== undefined)) {
        return true;
    }

    if (tile.type === 'group') {
        return false;
    }

    const own = ownOptions(list, tile);
    const after = pickStyle(list, tile, style).tile as ScreenTile & { options: Json };

    return styleOptions(tile.type).some((option) => {
        const value = valueAt(own, option.path);

        return value !== undefined && !deepEqual(valueAt(after.options, option.path) ?? null, value);
    });
}

/** The named style `tile` has from the list (TY-13); undefined where it has none, or names one the list lacks. */
export function givenStyle(list: StyleList, tile: Styled) : StyleEntry | undefined {
    return namedStyle(list, tile.type, tile.styleName);
}

/**
 * `tile` saved as a named style for its type (TY-13), and given it: the style holds its tile style
 * and every option it sets off what the defaults give it, so that it looks the same. A style of
 * that name for its type is replaced, and so changes every tile that has it.
 */
export function saveAsStyle(list: StyleList, tile: ScreenTile, name: string, shape?: StyleEntry['shape']) : { list: StyleEntry[]; tile: ScreenTile } {
    const current = [...(list ?? [])];
    const named = givenStyle(current, tile);
    const style = { ...inheritedTileStyle(current.filter((entry) => entry === named), tile), ...(tile.style ?? {}) };
    let options: Json = {};

    if (hasOptions(tile.type)) {
        const asDefaults = inheritedOptions(current, tile.type, undefined, optionsOf(tile));
        const given = inheritedOptions(current, tile.type, undefined, {});
        const own = withoutInherited(tileOptionsJsonSchema(tile.type), optionsOf(tile), asDefaults, given) as Json;
        const settable = new Set(styleOptions(tile.type).map((option) => option.path.join('.')));
        const kept = (value: Json, at: string[]) : Json => Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
            const path = [...at, key];
            if (settable.has(path.join('.'))) {
                return [[key, item]];
            }
            if (isObject(item)) {
                const inner = kept(item, path);
                return Object.keys(inner).length > 0 ? [[key, inner]] : [];
            }

            return [];
        }));

        options = kept(own, []);
        for (const part of styleParts(tile.type)) {
            const key = part.path[part.path.length - 1] as string;
            const parent = parentAt(options, part.path, true) as Json;
            const has = isObject(valueAt(optionsOf(tile), part.path));
            parent[key] = has ? { ...(isObject(parent[key]) ? parent[key] : {}) } : null;
        }
    }

    const entry = { name, type: tile.type, ...(shape ? { shape } : {}), style, options } as StyleEntry;
    const at = current.findIndex((each) => each.name !== undefined && each.type === tile.type && nameKey(each.name) === nameKey(name));
    const next = at >= 0 ? current.map((each, index) => (index === at ? entry : each)) : [...current, entry];
    const { style: _style, ...plain } = tile;

    return { list: next, tile: restyled({ ...plain, styleName: tile.styleName } as ScreenTile, current, next, { styleName: name, dropped: hasOptions(tile.type) ? pathsSetBy(tile.type as TileType, options, ownOptions(current, tile)) : [] }) };
}

/** The named style `name` for `type` renamed (TY-13), on the tiles that have it too. */
export function renameStyle(dashboard: Dashboard, type: ScreenTile['type'], name: string, newName: string) : Dashboard {
    const list = dashboard.tileStyles ?? [];
    const entry = namedStyle(list, type, name);
    if (!entry) {
        return dashboard;
    }

    const renamed = list.map((each) => (each === entry ? { ...each, name: newName } : each));

    return withTiles({ ...dashboard, tileStyles: renamed }, (tile) => (givenStyle(list, tile) === entry ? { ...tile, styleName: newName } : tile));
}

/** The named style `name` for `type` deleted (TY-13): the tiles that had it keep how they look, its values theirs now. */
export function deleteStyle(dashboard: Dashboard, type: ScreenTile['type'], name: string) : Dashboard {
    const list = dashboard.tileStyles ?? [];
    const entry = namedStyle(list, type, name);
    if (!entry) {
        return dashboard;
    }

    const kept = list.filter((each) => each !== entry);
    const { tileStyles: _list, ...rest } = dashboard;
    const next: Dashboard = kept.length > 0 ? { ...rest, tileStyles: kept } : rest;

    return withTiles(next, (tile) => {
        if (givenStyle(list, tile) !== entry) {
            return tile;
        }

        const { styleName: _styleName, ...plain } = tile;
        const style = { ...entry.style, ...(tile.style ?? {}) };

        return { ...plain, ...(Object.keys(style).length > 0 ? { style } : {}) } as ScreenTile;
    });
}

/** The style keys that `entries` set. */
const styleKeysSetBy = (entries: readonly StyleEntry[]) : Set<string> => new Set(entries.flatMap((entry) => Object.entries(entry.style).filter(([, value]) => value !== undefined).map(([key]) => key)));

/** `style` without `keys`; undefined where nothing is left. */
function styleWithout(style: TileStyle | undefined, keys: ReadonlySet<string>) : TileStyle | undefined {
    const left = Object.entries(style ?? {}).filter(([key, value]) => value !== undefined && !keys.has(key));

    return left.length > 0 ? (Object.fromEntries(left) as TileStyle) : undefined;
}

/** `options` without the values at `paths`, a copy. */
function optionsWithout(options: Json, paths: readonly (readonly string[])[]) : Json {
    const result = copy(options);
    for (const path of paths) {
        const parent = parentAt(result, path, false);
        if (parent) {
            delete parent[path[path.length - 1] as string];
        }
    }

    return result;
}

/**
 * The dashboard's tiles following its defaults (style-templates.md QSY-2, "Let them follow"; issue
 * #50): where the defaults set something, a tile's own value there goes, and the named style's it
 * has, so that the defaults show. The rest stays: a gauge's look of its own where the defaults set
 * none, and its named style. Named styles that no tile has are left as they are.
 */
export function followingDefaults(dashboard: Dashboard) : Dashboard {
    const list = dashboard.tileStyles ?? [];
    const defaultsFor = (type: ScreenTile['type'] | undefined) : StyleEntry[] => list.filter((entry) => entry.name === undefined && (entry.type === undefined || entry.type === type));
    const tiles = dashboard.screens.flatMap((screen) => screen.tiles);
    const used = new Set(tiles.map((tile) => givenStyle(list, tile)).filter((entry) => entry !== undefined));

    // The named styles the tiles have, without what the defaults set.
    const stripped = list.map((entry) => {
        if (!used.has(entry)) {
            return entry;
        }

        const defaults = defaultsFor(entry.type);
        const type = entry.type;
        const paths = type !== undefined && hasOptions(type) ? defaults.filter((each) => each.type === type).flatMap((each) => pathsSetBy(type, each.options)) : [];

        return { ...entry, style: styleWithout(entry.style, styleKeysSetBy(defaults)) ?? {}, options: optionsWithout(entry.options, paths) } as StyleEntry;
    });
    const restyledDashboard = withTileStyles(dashboard, stripped);

    return withTiles(restyledDashboard, (tile) => {
        const defaults = defaultsFor(tile.type);
        const { style: own, ...plain } = tile;
        const style = styleWithout(own, styleKeysSetBy(defaults));
        const withStyle = (style ? { ...plain, style } : plain) as ScreenTile;
        if (!hasOptions(tile.type)) {
            return withStyle;
        }

        const type = tile.type;
        const dropped = defaults.filter((each) => each.type === type).flatMap((each) => pathsSetBy(type, each.options, ownOptions(stripped, tile)));

        return restyled(withStyle, stripped, stripped, { dropped });
    });
}

/** How many tiles of `type`, other than `tile`, "Use for every …" would change (TY-15): those that do not have a named style. */
export function tilesFollowing(dashboard: Dashboard, type: ScreenTile['type'], except?: string) : number {
    return dashboard.screens.reduce((count, screen) => count + screen.tiles.filter((tile) => tile.type === type && tile.id !== except).length, 0);
}

/** The defaults for `type` (TY-11): its entries without a name, together, as the editor shows them. */
export function typeDefaults(list: StyleList, type: ScreenTile['type'] | undefined) : { style: TileStyle; options: Json } {
    const style: Record<string, unknown> = {};
    const options: Json = {};

    for (const entry of list ?? []) {
        if (entry.name === undefined && entry.type === type) {
            Object.assign(style, Object.fromEntries(Object.entries(entry.style).filter(([, value]) => value !== undefined)));
            Object.assign(options, overlaid(options, entry.options));
        }
    }

    return { style: style as TileStyle, options };
}

/**
 * `list` with the defaults for `type` (or for every tile) set to `style` and `options` (TY-15):
 * written into the last of its entries, the others of that kind left out; or, where it has none,
 * a new one before the first named style, so that a named style stays over the defaults.
 */
export function withTypeDefaults(list: StyleList, type: ScreenTile['type'] | undefined, style: TileStyle, options: Json = {}) : StyleEntry[] {
    const current = [...(list ?? [])];
    const isMine = (entry: StyleEntry) : boolean => entry.name === undefined && entry.type === type;
    const setStyle = Object.fromEntries(Object.entries(style).filter(([, value]) => value !== undefined));
    const isEmpty = Object.keys(setStyle).length === 0 && Object.keys(options).length === 0;
    const entry = { ...(type ? { type } : {}), style: setStyle, options } as StyleEntry;
    const last = current.findLastIndex(isMine);

    if (last >= 0) {
        const kept = current.flatMap((each, index) => (index === last ? (isEmpty ? [] : [entry]) : isMine(each) ? [] : [each]));

        return kept;
    }

    if (isEmpty) {
        return current;
    }

    const firstNamed = current.findIndex((each) => each.name !== undefined);
    const at = firstNamed >= 0 ? firstNamed : current.length;

    return [...current.slice(0, at), entry, ...current.slice(at)];
}

/** The types that have defaults of their own in the list (TY-15), in the list's order. */
export function typesWithDefaults(list: StyleList) : ScreenTile['type'][] {
    return [...new Set((list ?? []).filter((entry) => entry.name === undefined && entry.type !== undefined).map((entry) => entry.type as ScreenTile['type']))];
}

/** One value a tile sets of its own look, for "Use for every …" (TY-15): `style.background`, `options.gauge.colors`, with its name and value. */
export interface OwnLookValue {
    readonly key: string;
    readonly label: string;
    readonly value: unknown;
}

const TILE_STYLE_JSON = z.toJSONSchema(TileStyleSchema, { io: 'input', unrepresentable: 'any' }) as Json;

/** A tile style as JSON Schema: its fields' titles, and their choices' labels (`x-labels`). */
export function tileStyleJsonSchema() : Readonly<Record<string, unknown>> {
    return TILE_STYLE_JSON;
}

/** The title of the option at `path` in an options' JSON Schema, with those of the objects on its way: "Gauge: Gradient". */
function titleAt(schema: Json, path: readonly string[]) : string {
    const titles: string[] = [];
    let current: Json | undefined = schema;

    for (const step of path) {
        const holders: Json[] = current ? [current, ...[...(Array.isArray(current.anyOf) ? current.anyOf : []), ...(Array.isArray(current.oneOf) ? current.oneOf : [])].filter(isObject)] : [];
        const next = holders.map((holder) => (isObject(holder.properties) ? holder.properties[step] : undefined)).find(isObject);
        titles.push(typeof next?.title === 'string' ? next.title : step);
        current = next;
    }

    return titles.join(': ');
}

/**
 * What `tile` sets of its own look (TY-15), one value each: its tile style's values, and the options
 * it sets off what the list gives it that a style may set. What "Use for every …" offers to take.
 */
export function ownLookValues(list: StyleList, tile: ScreenTile) : OwnLookValue[] {
    const values: OwnLookValue[] = [];
    const styleTitles = isObject(TILE_STYLE_JSON.properties) ? TILE_STYLE_JSON.properties : {};

    for (const [key, value] of Object.entries(tile.style ?? {})) {
        if (value !== undefined) {
            const property = styleTitles[key];
            values.push({ key: `style.${key}`, label: isObject(property) && typeof property.title === 'string' ? property.title : key, value });
        }
    }

    if (hasOptions(tile.type)) {
        const own = ownOptions(list, tile);
        const schema = tileOptionsJsonSchema(tile.type);

        for (const option of styleOptions(tile.type)) {
            const value = valueAt(own, option.path);
            if (value !== undefined) {
                values.push({ key: `options.${option.path.join('.')}`, label: titleAt(schema, option.path), value });
            }
        }
    }

    return values;
}

/**
 * "Use for every …" (TY-15): the values of `tile`'s own look that `keys` names (`ownLookValues`;
 * all of them when left out) become the style of its type, added to what it was, and are taken off
 * the tile, which then follows that style as the type's other tiles do. The values not taken stay
 * the tile's own (the owner, 2026-11-09: a tile's unit or caption should not spread unasked).
 */
export function useForEveryTile(dashboard: Dashboard, tile: ScreenTile, keys?: readonly string[]) : Dashboard {
    const list = dashboard.tileStyles ?? [];
    const current = typeDefaults(list, tile.type);
    const taken = new Set(keys ?? ownLookValues(list, tile).map((value) => value.key));
    const takenStyle = Object.fromEntries(Object.entries(tile.style ?? {}).filter(([key, value]) => value !== undefined && taken.has(`style.${key}`)));
    const keptStyle = Object.fromEntries(Object.entries(tile.style ?? {}).filter(([key, value]) => value !== undefined && !taken.has(`style.${key}`)));
    const options: Json = copy(current.options);
    const dropped: string[][] = [];

    if (hasOptions(tile.type)) {
        const own = ownOptions(list, tile);
        for (const option of styleOptions(tile.type)) {
            const value = valueAt(own, option.path);
            if (value !== undefined && taken.has(`options.${option.path.join('.')}`)) {
                (parentAt(options, option.path, true) as Json)[option.path[option.path.length - 1] as string] = copy(value);
                dropped.push([...option.path]);
            }
        }
    }

    const next = withTypeDefaults(list, tile.type, { ...current.style, ...takenStyle }, options);
    const { style: _style, ...plain } = tile;
    const kept = (Object.keys(keptStyle).length > 0 ? { ...plain, style: keptStyle } : plain) as ScreenTile;
    const moved = withTile(dashboard, restyled(kept, list, list, { dropped }));

    return withTileStyles(moved, next);
}

/**
 * The parts (`gauge`, `sparkline`) that "Use for every …" with `keys` would give tiles of `tile`'s
 * type that have none (TY-15): under one rule for every entry, a gauge's value in the type's style
 * gives every tile of the type a gauge (the owner, 2026-11-10), which the dialog says.
 */
export function partsAddedForEvery(dashboard: Dashboard, tile: ScreenTile, keys?: readonly string[]) : string[] {
    if (!hasOptions(tile.type)) {
        return [];
    }

    const type = tile.type;
    const after = useForEveryTile(dashboard, tile, keys);
    const tilesOf = (each: Dashboard) : ScreenTile[] => each.screens.flatMap((screen) => screen.tiles).filter((other) => other.type === type && other.id !== tile.id);
    const before = new Map(tilesOf(dashboard).map((other) => [other.id, other]));

    return styleParts(type)
        .filter((part) => tilesOf(after).some((other) => isObject(valueAt(optionsOf(other), part.path)) && !isObject(valueAt(optionsOf(before.get(other.id) ?? other), part.path))))
        .map((part) => part.path.join('.'));
}

/** The value at `path` in `root` (a tile's options), for the editor; undefined where a step is missing. */
export function optionAt(root: unknown, path: readonly string[]) : unknown {
    return valueAt(root, path);
}

/**
 * Where a tile's option at `path` comes from where the tile does not set it (tile-editor.md TE-2):
 * the last entry of the list that gives it, over the others; undefined where none does, or the last
 * that names it takes it away (`null`): then it is the app's default.
 */
export function optionSourceOf(list: StyleList, tile: ScreenTile, path: readonly string[]) : StyleEntry | undefined {
    let source: StyleEntry | undefined;

    for (const entry of entriesFor(list, tile)) {
        if (entry.type !== tile.type) {
            continue;
        }

        const value = valueAt(entry.options, path);

        if (value === null) {
            source = undefined;
        } else if (value !== undefined) {
            source = entry;
        }
    }

    return source;
}

/** What the list gives a tile's options with nothing of its own (TE-2), not yet parsed: the schema's defaults are under it. */
export function listOptionsFor(list: StyleList, tile: ScreenTile) : Json {
    return hasOptions(tile.type) ? optionsWithStyles(list, tile.type, tile.styleName, {}) : {};
}

/** Where a tile's tile-style property `key` comes from where the tile does not set it (tile-editor.md TE-2): the last entry that gives it; undefined: the app's default. */
export function styleSourceOf(list: StyleList, tile: Styled, key: keyof TileStyle) : StyleEntry | undefined {
    let source: StyleEntry | undefined;

    for (const entry of entriesFor(list, tile)) {
        if (entry.style[key] !== undefined) {
            source = entry;
        }
    }

    return source;
}

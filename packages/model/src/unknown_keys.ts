import { ScreenTileSchema } from './dashboard.ts';
import { inputJsonSchema } from './parse.ts';

// The keys of a tile's JSON that the file format does not have (tile-json.md TJ-7): a misspelled
// option ("textSize" for "size") is not refused by the schemas, which drop what they do not know,
// so a tile written by hand would keep it in the file and ignore it. Found by walking the tile's
// JSON Schema (as a file writes it) beside the JSON: a key is unknown where no variant of the
// object's schema that fits the value names it, and none takes other keys.

type Schema = Record<string, unknown>;

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

let tileSchema: Schema | undefined;

/** The variants a schema offers for one value: itself, and those of its unions, at any depth. */
function variantsOf(schema: Schema) : Schema[] {
    const nested = [...(Array.isArray(schema.anyOf) ? schema.anyOf : []), ...(Array.isArray(schema.oneOf) ? schema.oneOf : []), ...(Array.isArray(schema.allOf) ? schema.allOf : [])];

    return [schema, ...nested.filter(isRecord).flatMap(variantsOf)];
}

/** Whether a variant fits an object: the values it fixes (a `type`'s const) are the object's. */
function fits(variant: Schema, value: Record<string, unknown>) : boolean {
    if (!isRecord(variant.properties)) {
        return false;
    }

    return Object.entries(variant.properties).every(([key, property]) => !isRecord(property) || property.const === undefined || !(key in value) || value[key] === property.const);
}

/** Whether an object schema takes keys it does not name: a record, or a loose object. */
const takesOtherKeys = (variant: Schema) : boolean => variant.additionalProperties !== undefined && variant.additionalProperties !== false;

/** What in `value` `schema` does not know; where a value fits several variants, only what none of them knows. */
function unknownIn(schema: unknown, value: unknown, path: string) : string[] {
    if (!isRecord(schema)) {
        return [];
    }

    const variants = variantsOf(schema);

    if (Array.isArray(value)) {
        const items = variants.map((variant) => variant.items).find(isRecord);

        return items ? value.flatMap((item, index) => unknownIn(items, item, `${path}.${index}`)) : [];
    }

    if (!isRecord(value)) {
        return [];
    }

    // A schema that takes other keys (a record, a loose object) checks only what it says of them.
    const open = variants.filter(takesOtherKeys);

    if (open.length > 0) {
        const values = open.map((variant) => variant.additionalProperties).filter(isRecord);

        return values.length === 0 ? [] : Object.entries(value).flatMap(([key, item]) => common(values.map((each) => unknownIn(each, item, `${path}.${key}`))));
    }

    const fitting = variants.filter((variant) => fits(variant, value));

    if (fitting.length === 0) {
        return [];
    }

    return Object.entries(value).flatMap(([key, item]) => {
        const named = fitting.map((variant) => (variant.properties as Schema)[key]).filter((property) => property !== undefined);

        return named.length === 0 ? [`${path}.${key}`] : common(named.map((property) => unknownIn(property, item, `${path}.${key}`)));
    });
}

/** What every list holds. */
function common(lists: readonly string[][]) : string[] {
    const [first, ...rest] = lists;

    return (first ?? []).filter((item) => rest.every((list) => list.includes(item)));
}

/** The paths (`options.textSize`) of the keys of a tile's JSON that no tile of its type has. */
export function unknownTileKeys(json: unknown) : string[] {
    tileSchema ??= inputJsonSchema(ScreenTileSchema);

    return [...new Set(unknownIn(tileSchema, json, '').map((path) => path.replace(/^\./, '')))];
}

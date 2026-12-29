import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_STYLES, LOOK_DEFAULTS, STYLE_DEFAULTS, TILE_OPTIONS_SCHEMAS, TileStyleSchema, styleOptions } from '../src/index.ts';

// The style defaults as data (style-templates spec SY-1, SY-2, SY-5): the file and the schemas agree.

const STYLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles');
const isObject = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The leaves of the file's defaults for a type, by their path: `sparkline.color`. */
function leaves(value: unknown, at: string[] = [], out = new Map<string, unknown>()) : Map<string, unknown> {
    if (!isObject(value)) {
        out.set(at.join('.'), value);

        return out;
    }

    for (const [key, child] of Object.entries(value)) {
        leaves(child, [...at, key], out);
    }

    return out;
}

describe('style defaults (style-templates.md SY-1, SY-2)', () => {
    it('has defaults only of options a style may set, each the default the schema gives', () => {
        const file = LOOK_DEFAULTS as Record<string, unknown>;

        for (const type of Object.keys(TILE_OPTIONS_SCHEMAS) as (keyof typeof TILE_OPTIONS_SCHEMAS)[]) {
            const fromSchema = new Map(styleOptions(type).filter((option) => 'default' in option).map((option) => [option.path.join('.'), option.default]));
            const fromFile = file[type] === undefined ? new Map<string, unknown>() : leaves(file[type]);

            for (const [key, value] of fromFile) {
                expect(fromSchema.has(key), `${type}.${key}`).toBe(true);
                expect(fromSchema.get(key), `${type}.${key}`).toEqual(value);
            }
        }

        expect(Object.keys(file).filter((type) => !(type in TILE_OPTIONS_SCHEMAS))).toEqual([]);
    });

    it('has the whole tile style but the properties that follow another or the type\'s own drawing, each as the schema allows', () => {
        const raw = JSON.parse(readFileSync(path.join(STYLES, 'defaults.json'), 'utf8')) as { tileStyle: Record<string, unknown> };
        const keys = Object.keys(TileStyleSchema.shape).filter((key) => !['text', 'iconColor', 'captionAlign', 'contentPosition', 'contentSize'].includes(key));

        expect(Object.keys(raw.tileStyle).sort()).toEqual(keys.sort());
        expect(STYLE_DEFAULTS.tileStyle).toEqual(raw.tileStyle);
    });

    it('keeps the base defaults the legacy tile had', () => {
        expect(STYLE_DEFAULTS.grid).toEqual({ margin: 4, spacing: 6 });
        expect(STYLE_DEFAULTS.tileStyle).toMatchObject({ background: '#151515', title: '#ffffe0', titleHeight: 26, padding: 5, radius: 4 });
    });
});

describe('built-in tile styles as files (style-templates.md SY-5)', () => {
    it('are every file under styles/tiles, found without a list, each named by its id, in their order', () => {
        const files = readdirSync(path.join(STYLES, 'tiles')).filter((name) => name.endsWith('.json'));

        expect(BUILT_IN_STYLES.map((style) => `${style.id}.json`).sort()).toEqual(files.sort());
        expect(BUILT_IN_STYLES.map((style) => style.order)).toEqual([...BUILT_IN_STYLES.map((style) => style.order)].sort((a, b) => a - b));
    });
});

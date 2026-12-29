/// <reference path="./import_meta_glob.d.ts" />

// The built-in style files (style-templates spec SY-5, SY-6), found by the build: every JSON file in
// `styles/tiles/` and `styles/dashboards/`, so that adding one is adding its file (the owner,
// 2026-11-09). Each file's id is its name, without `.json`.

/** A file's id, from its path: `../styles/tiles/card.json` is `card`. */
function idOf(path: string) : string {
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/, '');
}

const withIds = (files: Record<string, unknown>) : { id: string; file: unknown }[] => Object.entries(files).map(([path, file]) => ({ id: idOf(path), file }));

/** The built-in tile styles' files. */
export const TILE_STYLE_FILES = withIds(import.meta.glob('../styles/tiles/*.json', { eager: true, import: 'default' }));

/** The built-in dashboard templates' files. */
export const DASHBOARD_TEMPLATE_FILES = withIds(import.meta.glob('../styles/dashboards/*.json', { eager: true, import: 'default' }));

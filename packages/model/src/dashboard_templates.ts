import { z } from 'zod';
import { StyleEntrySchema, type Dashboard, type ScreenTile, type StyleEntry } from './dashboard.ts';
import { ColorSchema, about } from './schema_fields.ts';
import { DASHBOARD_TEMPLATE_FILES } from './style_files.ts';
import { followingDefaults, withTileStyles } from './style_list.ts';

// Dashboard style templates (style-templates spec SY-6 to SY-8): a dashboard's look without its
// content, applied by copying it into a dashboard. The built-in ones are the JSON files in
// `styles/dashboards/`, found by the build: adding one is adding its file (its id is its name).

/** A dashboard's look: what a template sets, anything left out the base default (SY-1). */
export const DashboardTemplateSchema = z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1).meta(about('Name', 'what the template picker shows')),
    description: z.string().optional().meta(about('Description', 'a line below the name in the picker')),
    background: ColorSchema.optional().meta(about('Background', 'behind every screen\'s tiles', 'color')),
    grid: z
        .object({
            margin: z.number().min(0).optional().meta(about('Margin', 'from the screen\'s edges, in pixels')),
            spacing: z.number().min(0).optional().meta(about('Spacing', 'between tiles, in pixels')),
        })
        .optional()
        .meta(about('Grid', 'its margin and spacing; the dashboard keeps its columns and rows')),
    /** Its styles (tile-styles.md TY-17): its defaults replace the dashboard's; its named ones are added, one of the same name for the same type replaced. */
    tileStyles: z.array(StyleEntrySchema).optional().meta(about('Tile styles', 'its defaults replace the dashboard\'s; its named styles are added, one of the same name for the same type replaced')),
});

export type DashboardTemplate = z.infer<typeof DashboardTemplateSchema>;

/** A built-in template's file: a template without its id (the file's name), with its place in the list (`order`, lowest first). */
export const TemplateFileSchema = DashboardTemplateSchema.omit({ id: true }).extend({ order: z.number().meta(about('Order', 'its place in the list, lowest first, then by name')) });

/** A dashboard template with its place in the list. */
export type OrderedTemplate = DashboardTemplate & { readonly order: number };

/**
 * A dashboard template read from its file (`styles/dashboards/<id>.json`, or one of the library's,
 * SY-10): it fails, naming the file (`where`), where the file is not one.
 */
export function readTemplateFile({ id, file }: { id: string; file: unknown }, where = 'styles/dashboards') : OrderedTemplate {
    const parsed = TemplateFileSchema.safeParse(file);

    if (!parsed.success) {
        throw new Error(`${where}/${id}.json: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
    }

    return DashboardTemplateSchema.extend({ order: z.number() }).parse({ id, ...parsed.data });
}

/** The built-in templates, in their `order` (then by name): the defaults first (SY-8). */
export const BUILT_IN_DASHBOARD_TEMPLATES: readonly DashboardTemplate[] = inOrder(DASHBOARD_TEMPLATE_FILES.map((each) => readTemplateFile(each)));

/** Templates in their `order` (then by name), without it. */
export function inOrder(templates: readonly OrderedTemplate[]) : DashboardTemplate[] {
    return [...templates].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)).map(({ order: _order, ...template }) => template);
}

/** A named style's key: its type and its name in any case, as TY-9 compares them. */
const styleKey = (style: StyleEntry) : string => `${style.type ?? ''}\n${(style.name ?? '').trim().toLowerCase()}`;

const isNamed = (style: StyleEntry) : boolean => style.name !== undefined;

const hasOwnStyle = (tile: ScreenTile) : boolean => tile.styleName !== undefined || (tile.style !== undefined && Object.values(tile.style).some((value) => value !== undefined));

/** How many tiles, groups included, have a style of their own or a named one, which a template's defaults would not change (QSY-2). */
export function tilesWithOwnStyle(dashboard: Dashboard) : number {
    return dashboard.screens.reduce((count, screen) => count + screen.tiles.filter(hasOwnStyle).length, 0);
}

/** The dashboard's named styles that the template's would replace: the same name for the same type. */
export function tileStylesReplacedBy(dashboard: Dashboard, template: DashboardTemplate) : string[] {
    const brought = new Set((template.tileStyles ?? []).filter(isNamed).map(styleKey));

    return (dashboard.tileStyles ?? []).filter((style) => isNamed(style) && brought.has(styleKey(style))).map((style) => style.name as string);
}

/**
 * The dashboard with the template's look (SY-7, tile-styles.md TY-17): its background, margin and
 * spacing replaced by the template's, each left out where the template has none (the base
 * default); its defaults (the styles without a name) replaced by the template's; the template's
 * named styles added, one of the same name for the same type replaced. With `clearOwnStyles`
 * ("Let them follow", QSY-2), the tiles follow its defaults where they set something; what they
 * leave alone of a tile's own look stays, its named style too (issue #50: a gauge's look went).
 */
export function applyDashboardTemplate(dashboard: Dashboard, template: DashboardTemplate, { clearOwnStyles = false } = {}) : Dashboard {
    const { background: _background, ...rest } = dashboard;
    const { margin: _margin, spacing: _spacing, ...grid } = dashboard.grid;
    const brought = template.tileStyles ?? [];
    const broughtKeys = new Set(brought.filter(isNamed).map(styleKey));
    const kept = (dashboard.tileStyles ?? []).filter((style) => isNamed(style) && !broughtKeys.has(styleKey(style)));
    const list = [...brought.filter((style) => !isNamed(style)), ...kept, ...brought.filter(isNamed)];
    const restyled: Dashboard = {
        ...rest,
        grid: { ...grid, ...(template.grid?.margin === undefined ? {} : { margin: template.grid.margin }), ...(template.grid?.spacing === undefined ? {} : { spacing: template.grid.spacing }) },
        ...(template.background === undefined ? {} : { background: template.background }),
    };
    const applied = withTileStyles(restyled, list);

    return clearOwnStyles ? followingDefaults(applied) : applied;
}

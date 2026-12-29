# Style defaults and built-in styles

The style values the app starts from, as data (style-templates.md). Every file here has the shape of a part of a dashboard's JSON (dashboard-schema.md), so what is here can be written in a dashboard, and the other way round.

## `defaults.json`: the base defaults (SY-1 to SY-3)

What a dashboard means where it leaves a style value out:
- `background`: behind the tiles;
- `grid`: `margin` around the grid and `spacing` between its tiles;
- `tileStyle`: the tile style, every property but `text` (each tile type's own color), `iconColor` (the title's) and `captionAlign` (the value's);
- `tileOptions.<type>`: defaults of tile options that set how a tile looks (a switch's colors, a gauge's gradient, a value's unit size, a text's size and alignment), nested as a tile's `options`. Other options keep their defaults in the schemas.

**Changing a value here changes the look of every dashboard that left it out**, since saving leaves out a value equal to its default. Change one only on purpose, and say so in the worklog and the release notes (**Changed**). A new look is a template, not a new default. A test (`test/style_defaults.test.ts`) checks the file against the schemas.

Why the values are what they are (from the code, where they were until 2026-11-09):
- **The tile style is the legacy tile's** (TS-1, the owner's defaults): background `#151515`, the title `#ffffe0` (LightYellow) in capitals, centered (TS-14, TS-15), in a row of 26 pixels; padding 5, radius 4, no border (2 pixels when one is set).
- **The caption** (SR-9, the owner's): 60 % of the title's height, gray `#808080`; lined up as the number.
- **The icon** (TS-10, TS-11, issue #21): at the top right, where it was; 30 pixels, the owner's.
- **The box** (DS-8) shown; **no shadow**; switched on, the owner's: black at `0x30`, straight below, 2 pixels of blur (DS-5, issue #35).
- **The gauge style** `ticks`: the legacy dial.
- **The spacing:** 4 around the grid, 6 between tiles.

## `tiles/<id>.json`: the built-in tile styles (TY-4, SY-5)

**To add a style, add its file here**: nothing else to change (the owner, 2026-11-09). The build finds every file in this folder (`import.meta.glob`, in `src/style_files.ts`); its name is its id, which a tile's `styleName` names, so do not rename one tiles may use. A file holds:

```json
{
    "name": "Card",
    "order": 20,
    "types": ["value", "switch"],
    "shape": "wide",
    "style": { "background": "#1a2030", "radius": 14 },
    "options": {}
}
```

- `name`: what the style picker shows.
- `order`: its place in the list, lowest first (then by name); "The dashboard's style" always comes first.
- `types` (optional): the tile types it is offered for, `"group"` included; left out, **every tile type and groups**.
- `shape` (optional): `wide`, `square` or `tall`, the shape it is made for (TY-10); left out, any.
- `style`: a tile style, the keys of a tile's `style` in a dashboard (dashboard-schema.md), any of them. The built-in ones below only arrange a tile (alignment, capitals, the icon's place, sizes, the gauge style) and leave its colors to the dashboard; a style that sets a background or a color overrides the dashboard's look on the tiles it is given to.
- `options` (optional): options of a tile type, as a tile's `options` nest them: any but those that name a data source, a command or what it sends, or a credential (TY-2). A style picked is added to the dashboard's `tileStyles` and stays linked to the tile (tile-styles.md TY-13): it gives the tile its values under the tile's own, and the tile's other options stay as they are. `null` takes away what a style above it in the dashboard's list sets, so that the default shows. A part (a value tile's `gauge` or `sparkline`) given as an object is added where the tile has none, and `null` takes it away. A style that sets any must be for exactly one type (`"types": ["value"]`); an option it may not set, or one the type does not have, is refused.

A file that is not one of these fails the model's tests and the app's start, naming the file.

The styles (the owner, 2026-11-09, replacing the first set, which set colors over the dashboard's look; 2026-11-11, compact, icon-left and no-extras removed, bar and spark added; 2026-11-30, centered and left, the two for every type and groups, removed), all for value tiles: **unit-below**, **trend-below** (wide: a sparkline below the value), **trend-behind** (Spark behind; wide: the day's line filled behind the value, at the left), **dial**, **ring**, **arc** (square: a gauge, the dial the legacy one), **bar** (a gauge of cells, green to red, 0 to 100), **spark** (a filled sparkline, 40 % of the tile high, line width 2).

## `dashboards/<id>.json`: the built-in dashboard templates (SY-6)

The same: **add a file to add a template.** A file holds `name`, `order`, a `description`, and the look it gives: `background`, `grid` (`margin`, `spacing`), and `tileStyles` as a dashboard has them (tile-styles.md TY-11): its entries without a name replace the dashboard's, its named ones are added; what it leaves out is the base default. Classic (`order` 10) is the defaults with a margin of 8 and a spacing of 10 (the owner, 2026-11-30; until then it set nothing).

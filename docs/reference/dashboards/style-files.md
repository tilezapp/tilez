---
title: "Style files"
description: "Tile styles and dashboard templates as files: what they hold, and the ones built in."
sidebar:
  order: 3
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Tile styles and dashboard templates are JSON files. The app has its own built in, and offers those of the style library on Tilez Cloud after them, which a site admin uploads on its admin page. A file's name, without `.json`, is its id: lower-case letters, digits and dashes, and not the name of a built-in one.

## Tile style files

A style file is a named style to pick for a tile in the editor, as a named entry of a dashboard's [tile styles](dashboard-file.md#tile-styles) is: a [tile style](tile-style.md) (its background, border, title and the like) and values for options of one tile type. Picked for a tile, it is added to the dashboard's tile styles under its name, and the tile is given it (`styleName`):

- the tile's own tile style goes, and its own options that the style sets, so that the style shows;
- the tile's other options stay as they are; `null` in the style puts an option back to its default;
- a part, such as a value tile's `gauge` or `sparkline`, given as an object is added where the tile has none, and `null` takes it away.

A style can set any option of its type except the tile's data sources, the commands it sends and what they send, and credentials: each type's page marks those. "Standard" takes the tile's named style and its own tile style away, so that the dashboard's tile styles show.

```json
{
    "name": "Coffee",
    "order": 200,
    "types": ["switch"],
    "style": { "titleAlign": "left" },
    "options": { "onIcon": "mug-hot", "offIcon": "mug-saucer", "onColor": null }
}
```

| Field | Type | Default | What |
|---|---|---|---|
| `name` | text | **required** | **Name**. What the style picker shows. |
| `shape` | one of `wide`, `square`, `tall` |  | **Shape**. The tile shape it is made for; left out: any. |
| `style` | object | `{}` | **Tile style**. Any of a tile style's properties. Its fields: [Tile style](tile-style.md). |
| `options` | object | `{}` | **Options**. Options of its tile type, as a tile's options nest them, but none that names a data source, a command or a credential; null puts one back to its default. A style that sets any must be for one type (`"types": ["value"]`). Which options a type has, and which a style can't set: its page under [Tiles](dashboard-file.md#tile-types). A file that sets an option a style can't set, or one its type lacks, is refused. |
| `order` | number | **required** | **Order**. Its place in the list, lowest first, then by name. |
| `types` | list, each one of `value`, `graph`, `solar`, `thermostat`, `video`, `image`, `light`, `switch`, `action`, `table`, `status`, `forecast`, `radar`, `text`, `clock`, `group` |  | **Tile types**. The types it is offered for, group included; every type and groups when left out. |

### Built in

| Id | Name | For | Shape |
|---|---|---|---|
| `unit-below` | Unit below | `value` | any |
| `trend-below` | Trend below | `value` | wide |
| `trend-behind` | Spark behind | `value` | wide |
| `dial` | Dial | `value` | square |
| `ring` | Ring | `value` | square |
| `arc` | Arc | `value` | square |
| `bar` | Bar | `value` | any |
| `spark` | Spark | `value` | any |

## Dashboard template files

A dashboard's look without its content: applying one replaces the dashboard's background, margin and spacing, and its tile styles without a name, with the template's, and adds its named styles. What it leaves out is the default.

| Field | Type | Default | What |
|---|---|---|---|
| `name` | text | **required** | **Name**. What the template picker shows. |
| `description` | text |  | **Description**. A line below the name in the picker. |
| `background` | color |  | **Background**. Behind every screen's tiles. |
| `grid` | object |  | **Grid**. Its margin and spacing; the dashboard keeps its columns and rows. |
| `grid.margin` | number, at least 0 |  | **Margin**. From the screen's edges, in pixels. |
| `grid.spacing` | number, at least 0 |  | **Spacing**. Between tiles, in pixels. |
| `tileStyles` | list |  | **Tile styles**. Its defaults replace the dashboard's; its named styles are added, one of the same name for the same type replaced. |
| `tileStyles[].name` | text |  | **Name**. A style to pick, by this name; left out: a default. |
| `tileStyles[].type` | one of `value`, `graph`, `solar`, `thermostat`, `video`, `image`, `light`, `switch`, `action`, `table`, `status`, `forecast`, `radar`, `text`, `clock`, `group` |  | **Tile type**. The tiles it is for; left out: every tile and group. |
| `tileStyles[].shape` | one of `wide`, `square`, `tall` |  | **Shape**. A named style's: the tile shape it is made for; left out: any. |
| `tileStyles[].style` | object | `{}` | **Tile style**. Any of a tile style's properties. Its fields: [Tile style](tile-style.md). |
| `tileStyles[].options` | object | `{}` | **Options**. Options of its tile type, as a tile's options nest them, but none that names a data source, a command or a credential; null puts one back to its default. |
| `order` | number | **required** | **Order**. Its place in the list, lowest first, then by name. |

### Built in

| Id | Name | What |
|---|---|---|
| `classic` | Classic | Dark gray tiles on black, the titles in capitals. |
| `night-blue` | Night blue | Raised blue-gray tiles with a thin border on a deep blue: the demo's look. |
| `graphite` | Graphite | Flat, rounded dark gray tiles, the titles as typed at the left. |
| `outline` | Outline | No tile backgrounds: a thin gray border around each tile, on black. |

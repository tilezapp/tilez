---
title: "Tile style"
description: "How a tile looks: its background, border, title, icon, shadow and the like."
sidebar:
  order: 2
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A tile style says how a tile looks. Every property is optional. Where a tile leaves one out, the dashboard's [tile styles](dashboard-file.md#tile-styles) give it; where they leave it out too, the default below.

A tile style is written in these places:

- an entry of a dashboard's `tileStyles` (`tileStyles[].style`): for every tile, a type's tiles, or the tiles given a named style;
- a tile's or a group's `style`: over what the dashboard's tile styles give it;
- a value tile's style rules (`styleRules[].style`): over the tile's own, while the rule holds;
- a style file ([style files](style-files.md)).

Sizes are in pixels. A color may be `none` where its type says so: no background, border or icon background at all.

| Field | Type | Default | What |
|---|---|---|---|
| `background` | color or `none` | `#151515` | **Background**. |
| `padding` | number, at least 0 | `5` | **Padding**. Room inside the tile, in pixels. |
| `radius` | number, at least 0 | `4` | **Corner radius**. In pixels. |
| `border` | color or `none` | `none` | **Border**. |
| `borderWidth` | number, at least 0 | `2` | **Border width**. In pixels. |
| `title` | color | `#ffffe0` | **Title color**. The title and its icon. |
| `titleHeight` | number, at least 0 | `26` | **Title height**. In pixels. |
| `titleBackground` | color or `none` | `none` | **Title background**. Out to the edges of the tile. |
| `titleUppercase` | `true` or `false` | `true` | **Title in capitals**. |
| `titleAlign` | one of `left`, `center`, `right` | `center` | **Title alignment**. Across its row. |
| `titlePosition` | one of `top` (At the top), `bottom` (At the bottom) | `top` | **Title position**. Above or below the content. |
| `contentPosition` | one of `top-left`, `top-center` (Top middle), `top-right`, `middle-left`, `middle-center` (Middle), `middle-right`, `bottom-left`, `bottom-center` (Bottom middle), `bottom-right` |  | **Content position**. A value tile's number, a light's or a switch's icon: where it goes in the tile. |
| `contentSize` | number, 10 to 100 |  | **Content size**. In percent of the room it has; empty: it fills it. |
| `text` | color | the tile type's own | **Text color**. Where the tile has no color of its own for it. |
| `gaugeStyle` | one of `ticks`, `arc`, `marker`, `needle`, `half`, `ring`, `rings`, `blocks`, `glow`, `bar`, `cells`, `thermometer`, `tank`, `bullet`, `dots`, `minimal` | `ticks` | **Gauge style**. How a gauge or dial is drawn. |
| `valueAlign` | one of `left`, `center`, `right` | `center` | **Value alignment**. A value tile's number and its unit; a gauge stays in the middle. |
| `captionSize` | number, 10 to 400 | `60` | **Caption size**. In percent of the title height. |
| `captionColor` | color | `#808080` | **Caption color**. |
| `captionAlign` | one of `left`, `center`, `right` | the value's | **Caption alignment**. As the value when left out. |
| `iconPosition` | one of `top-left`, `top-center` (Top middle), `top-right`, `bottom-left`, `bottom-center` (Bottom middle), `bottom-right` | `top-right` | **Icon position**. A corner, or the middle of the top or bottom edge; over the title and the content. |
| `iconSize` | number, at least 0 | `30` | **Icon size**. In pixels; with a background, the size of the background. |
| `iconColor` | color | the title's | **Icon color**. The title's when left out. |
| `iconBackground` | color or `none` | `none` | **Icon background**. |
| `iconRadius` | number, at least 0 | `0` | **Icon corner radius**. Of its background, in pixels; half the icon size makes a circle. |
| `iconMargin` | number, at least 0 | `0` | **Icon margin**. Room between it and the tile's edges, beyond the padding, in pixels. |
| `showBackground` | `true` or `false` | `true` | **Background, border and shadow**. Off: none of them, whatever they are set to; for a tile laid over others. |
| `shadow` | `true` or `false` | `false` | **Shadow**. |
| `shadowColor` | color | `#30000000` | **Shadow color**. With its opacity: #aarrggbb. |
| `shadowX` | number | `0` | **Shadow right**. In pixels; below 0 to the left. |
| `shadowY` | number | `0` | **Shadow down**. In pixels; below 0 upwards. |
| `shadowBlur` | number, at least 0 | `2` | **Shadow blur**. In pixels. |

The background, the border and the shadow are not drawn when `showBackground` is `false`, whatever they are set to.

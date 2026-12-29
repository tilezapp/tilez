---
title: "Text tile"
description: "Your own text, such as a note, or a device’s state in words."
sidebar:
  order: 5
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Your own text, such as a note, or a device’s state in words.

In a dashboard file: `"type": "text"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "text",
    "layout": { "x": 1, "y": 1, "width": 4, "height": 1 },
    "options": { "text": "Welcome home", "size": 28, "align": "left" }
}
```

It has no data source.

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `text` | text | `""` | **Text**. Shown where the tile has no data source. |
| `source` | data source name | `primary` | **Data source**. One of the tile's data sources, by name, that gives a text, a number, on or off or a level. Its value instead of the text. *A style can't set it.* |
| `unit` | text | `""` | **Unit**. Shown after the number, such as W or °C. |
| `size` | number, above 0 | `20` | **Text size**. In pixels. |
| `align` | one of `left`, `center`, `right` | `center` | **Horizontal alignment**. |
| `valign` | one of `top`, `center` (Middle), `bottom` | `center` | **Vertical alignment**. Up and down. |
| `wrap` | `true` or `false` | `true` | **Word wrap**. Off: each line stays one line, cut off at the edge. |

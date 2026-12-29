---
title: "Light tile"
description: "A light that a tap switches on or off."
sidebar:
  order: 2
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A light that a tap switches on or off.

In a dashboard file: `"type": "light"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "light",
    "label": "Floor lamp",
    "layout": { "x": 1, "y": 1, "width": 1, "height": 1 },
    "dataSource": { "connection": "demo", "params": { "device": "living-lamp" } }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Light**. One of the tile's data sources, by name, that gives a light, on or off or a level. *A style can't set it.* |
| `icon` | icon name | `lightbulb` | **Icon**. By its name in the icon set. |
| `onStyle` | object |  | **Tile style when on**. How the tile looks while the light is on. The background can take the light's color. Its fields: [Tile style](../tile-style.md). |
| `offStyle` | object |  | **Tile style when off**. How the tile looks while the light is off, or not known yet. Its fields: [Tile style](../tile-style.md). |

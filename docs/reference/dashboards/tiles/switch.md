---
title: "Switch tile"
description: "A device that a tap switches on or off, such as a socket."
sidebar:
  order: 3
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A device that a tap switches on or off, such as a socket.

In a dashboard file: `"type": "switch"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "switch",
    "label": "Coffee machine",
    "layout": { "x": 1, "y": 1, "width": 1, "height": 1 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "coffee-machine", "value": "switch" }
    },
    "options": { "onIcon": "mug-hot", "offIcon": "mug-saucer", "onColor": "#ffcc00" }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Data source**. One of the tile's data sources, by name, that gives on or off. *A style can't set it.* |
| `onIcon` | icon name | `toggle-large-on` | **Icon when on**. By its name in the icon set. |
| `offIcon` | icon name | `toggle-large-off` | **Icon when off**. By its name in the icon set. |
| `onColor` | color | `#ffff00` | **Color when on**. |
| `offColor` | color | `#808080` | **Color when off**. |
| `onStyle` | object |  | **Tile style when on**. How the tile looks while it is on. Its fields: [Tile style](../tile-style.md). |
| `offStyle` | object |  | **Tile style when off**. How the tile looks while it is off, or not known yet. Its fields: [Tile style](../tile-style.md). |

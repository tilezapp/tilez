---
title: "Radar tile"
description: "Rain of the past two hours on a map, as an animation (from the weather institutes)."
sidebar:
  order: 9
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Rain of the past two hours on a map, as an animation (from the weather institutes).

In a dashboard file: `"type": "radar"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "radar",
    "label": "Rain",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "weather", "value": "radar" }
    },
    "options": { "loop": true, "showTime": true }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Radar**. One of the tile's data sources, by name, that gives radar. *A style can't set it.* |
| `loop` | `true` or `false` | `true` | **Loop**. Plays the past two hours as an animation. Off: only the latest. |
| `showTime` | `true` or `false` | `true` | **Show the time**. The time of the frame shown, in a corner. |
| `rainOpacity` | number, 10 to 100 | `80` | **Rain opacity**. In percent: how solid the rain is drawn; lower shows more of the map. |

---
title: "Image tile"
description: "A still picture, such as a camera’s snapshot."
sidebar:
  order: 15
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A still picture, such as a camera’s snapshot.

In a dashboard file: `"type": "image"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "image",
    "label": "Garden",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "garden-camera", "value": "snapshot" }
    },
    "options": { "fit": "cover" }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Picture**. One of the tile's data sources, by name, that gives an image. *A style can't set it.* |
| `fit` | one of `cover` (Fill), `contain` (Whole picture) | `cover` | **Fit**. How the picture fills the tile. |

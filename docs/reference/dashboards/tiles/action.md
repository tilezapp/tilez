---
title: "Action tile"
description: "A button that sends one command, starts a flow or a scene, or goes to another screen."
sidebar:
  order: 7
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A button that sends one command, starts a flow or a scene, or goes to another screen.

In a dashboard file: `"type": "action"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "action",
    "label": "Charge now",
    "layout": { "x": 1, "y": 1, "width": 1, "height": 1 },
    "dataSource": { "connection": "demo", "params": { "device": "ev-charger" } },
    "options": { "command": "mode", "argument": "now", "icon": "car-bolt" }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Data source**. One of the tile's data sources, by name: a device that takes commands. *A style can't set it.* |
| `command` | command name |  | **Command**. What a tap sends to the device; none when the tile goes to a screen. *A style can't set it.* |
| `argument` | text, number or `true` or `false` |  | **Argument**. Sent with the command, if it takes one. *A style can't set it.* |
| `icon` | icon name | `toggle-large-on` | **Icon**. By its name in the icon set. |

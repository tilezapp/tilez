---
title: "Status or mode tile"
description: "A state, such as a thermostat’s or a charger’s mode, as text or an icon. A tap can change it."
sidebar:
  order: 4
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A state, such as a thermostat’s or a charger’s mode, as text or an icon. A tap can change it.

In a dashboard file: `"type": "status"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "status",
    "label": "Car charger",
    "layout": { "x": 1, "y": 1, "width": 1, "height": 1 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "ev-charger", "value": "mode" }
    },
    "options": {
        "command": "mode",
        "states": [
            { "value": "pv", "text": "Solar", "icon": "solar-panel" },
            {
                "value": "now",
                "text": "Now",
                "icon": "car-bolt",
                "color": "#ffcc00"
            },
            { "value": "off", "text": "Off", "icon": "bolt-slash" }
        ]
    }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **State**. One of the tile's data sources, by name, that gives a text, a number, on or off, a level, a light or a thermostat. *A style can't set it.* |
| `command` | text |  | **Command**. What changes the state when you choose one. None: only show it. *A style can't set it.* |
| `states` | list | `[]` | **States**. Top to bottom: the first that matches the value is shown. *A style can't set it.* |
| `states[].value` | text, number or `true` or `false` |  | **Value**. The value that means this state, such as on or 2. |
| `states[].when` | condition |  | **When**. Or a condition on a number, such as value > 5. |
| `states[].text` | text |  | **Text**. Shown for this state. Empty: the value itself. |
| `states[].icon` | icon name |  | **Icon**. By its name in the icon set. |
| `states[].color` | color |  | **Color**. Of the icon and the text. |
| `states[].send` | text, number or `true` or `false` |  | **Value to send**. What choosing this state sends, if not its value. |
| `states[].style` | object |  | **Tile style**. The tile's style while it is this state. Its fields: [Tile style](../tile-style.md). |
| `show` | one of `both` (Icon and text), `icon` (Icon only), `text` (Text only) | `both` | **Show**. |
| `numberFormat` | number format | `0.##` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |

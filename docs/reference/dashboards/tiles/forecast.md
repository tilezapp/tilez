---
title: "Weather forecast tile"
description: "The weather for the next hours, days or week."
sidebar:
  order: 8
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

The weather for the next hours, days or week.

In a dashboard file: `"type": "forecast"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "forecast",
    "label": "Weather",
    "layout": { "x": 1, "y": 1, "width": 4, "height": 2 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "weather", "value": "forecast" }
    },
    "options": { "horizon": "medium", "slots": 6 }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Weather**. One of the tile's data sources, by name, that gives a forecast. *A style can't set it.* |
| `horizon` | one of `short` (Next hours), `medium` (Next days and nights), `long` (This week) | `medium` | **Forecast**. The next hours, the next days and nights, or the week. |
| `slots` | whole number, 1 to 24 |  | **How many**. Hours or days to show. Empty: 6 hours, 6 days and nights, or 7 days. |
| `showRain` | `true` or `false` | `true` | **Rain**. In mm, with its chance. |
| `showWind` | `true` or `false` | `true` | **Wind**. From the calmest to the strongest, with its direction. |
| `rainColors` | list | `[{"above":5,"color":"#ffa94d"},{"above":10,"color":"#ff7070"}]` | **Rain colors**. The rain in a color above an amount. The highest that applies wins. As they come, 5 and 10 mm are 0.2 and 0.4 in with imperial units. |
| `rainColors[].above` | number, at least 0 | **required** | **Above**. In the forecast's unit: mm or in for rain, kph or mph for wind. |
| `rainColors[].color` | color | **required** | **Color**. |
| `windColors` | list | `[{"above":20,"color":"#ffa94d"},{"above":40,"color":"#ff7070"}]` | **Wind colors**. The wind in a color above a speed. The highest that applies wins. As they come, 20 and 40 kph are 12 and 25 mph with imperial units. |
| `windColors[].above` | number, at least 0 | **required** | **Above**. In the forecast's unit: mm or in for rain, kph or mph for wind. |
| `windColors[].color` | color | **required** | **Color**. |

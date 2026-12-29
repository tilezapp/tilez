---
title: "Graph tile"
description: "Values over time, as lines or bars."
sidebar:
  order: 10
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Values over time, as lines or bars.

In a dashboard file: `"type": "graph"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "graph",
    "label": "Solar and use today",
    "layout": { "x": 1, "y": 1, "width": 4, "height": 2 },
    "dataSources": {
        "solar": {
            "connection": "demo",
            "params": { "device": "energy", "value": "pv", "history": "today" }
        },
        "use": {
            "connection": "demo",
            "params": { "device": "energy", "value": "house", "history": "today" }
        }
    },
    "options": {
        "graph": {
            "series": [
                {
                    "source": "solar",
                    "label": "Solar",
                    "color": "#ffcc00",
                    "fill": "fade"
                },
                { "source": "use", "label": "Use", "color": "#4fb3ff" }
            ],
            "unit": "W",
            "numberFormat": "0"
        }
    }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `graph` | object | **required** | **Graph**. |
| `graph.type` | one of `line` (Lines), `bar` (Bars) | `line` | **Kind**. Lines or bars. |
| `graph.lineWidth` | number, above 0 | `1` | **Line width**. In pixels. |
| `graph.series` | list | **required** | **Series**. The readings shown, each its own line or bars. *A style can't set it.* |
| `graph.series[].source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives readings over time or a number. |
| `graph.series[].fromHub` | `true` or `false` |  | **From the hub**. Use the history the Tilez Hub keeps of this value. Stays empty if the hub doesn’t log it. |
| `graph.series[].period` | text |  | **Period**. How far back. Empty: 24 hours. |
| `graph.series[].grouping` | text |  | **One point every**. Empty: chosen to fit the period. |
| `graph.series[].func` | one of `mean` (The average), `min` (The lowest), `max` (The highest), `last` (The last), `sum` (The sum) |  | **Each point shows**. Empty: the average. |
| `graph.series[].color` | color | `#ffffff` | **Color**. |
| `graph.series[].cumulative` | `true` or `false` | `false` | **Adds up**. Each value added to the ones before. |
| `graph.series[].label` | text |  | **Label**. Its name in the legend, and when you tap the graph. |
| `graph.series[].fill` | one of `none`, `solid` (Plain), `fade` (Fading out to the bottom) | `none` | **Fill**. The area under a line, in its color. |
| `graph.series[].thresholds` | list | `[]` | **Bar colors**. For bars: colors that start at a value, such as orange from 0.30 and red from 0.40. |
| `graph.series[].thresholds[].from` | number | **required** | **From**. The value this color starts at. |
| `graph.series[].thresholds[].color` | color | **required** | **Color**. |
| `graph.series[].chartOptions` | object |  | **Chart.js settings (JSON)**. For experts: Chart.js settings for this series, such as { "stepped": true }. |
| `graph.unit` | text | `""` | **Unit**. Shown after the values, such as W. |
| `graph.numberFormat` | number format | `0.#` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `graph.min` | number |  | **Lowest value**. At the bottom; from the readings when left out. |
| `graph.max` | number |  | **Highest value**. At the top; from the readings when left out. |
| `graph.timeAxis` | `true` or `false` | `true` | **Time axis**. The times along the bottom. |
| `graph.valueAxis` | `true` or `false` | `true` | **Value axis**. The values at the left. |
| `graph.grid` | `true` or `false` | `true` | **Grid lines**. Faint lines at the axes’ values. |
| `graph.legend` | `true` or `false` | `true` | **Legend**. The series’ labels, with more than one series. |
| `graph.barValues` | `true` or `false` | `false` | **Bar values**. Each bar’s value above it, where there is room. |
| `graph.chartOptions` | object |  | **Chart.js settings (JSON)**. For experts: Chart.js settings, such as { "scales": { "y": { "position": "right" } } }. |

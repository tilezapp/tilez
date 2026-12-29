---
title: "Value tile"
description: "A number with its unit, optionally on a gauge or with a graph."
sidebar:
  order: 1
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A number with its unit, optionally on a gauge or with a graph.

In a dashboard file: `"type": "value"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "value",
    "label": "Outside",
    "titleIcon": "temperature-half",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
    "dataSource": {
        "connection": "demo",
        "params": { "device": "weather-station", "value": "temperature" }
    },
    "options": { "numberFormat": "0.0", "unit": "°C", "gauge": { "min": -10, "max": 35 } }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Data source**. One of the tile's data sources, by name, that gives a number, a level or readings over time. *A style can't set it.* |
| `numberFormat` | number format | `0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `transform` | expression |  | **Adjust the value**. A calculation, such as value/1000 to show W as kW, or ftoc(value) to show °F as °C. |
| `color` | color |  | **Color**. Of the number. |
| `unit` | text | `""` | **Unit**. Shown after the number, such as °C. |
| `unitSize` | number, 25 to 400 | `100` | **Unit size**. In percent: 100 as usual, 200 double. |
| `unitPosition` | one of `right-top` (Right, at the top), `right-center` (Right, in the middle), `right-bottom` (Right, at the bottom), `below` (Below the number) | `right-top` | **Unit position**. Beside the number; a gauge has it below the number. |
| `caption` | text |  | **Caption**. A line of text below the value; style rules can change it. |
| `gauge` | object |  | **Gauge**. The value on a dial. *A style can add it or take it away.* |
| `gauge.min` | number | `0` | **Min**. |
| `gauge.max` | number | **required** | **Max**. |
| `gauge.colors` | gradient | `red-green` | **Gradient**. Pick one, or make your own from two or more colors. |
| `gauge.thresholds` | list | `[]` | **Thresholds**. Colors that start at a value, such as yellow from 24 and red from 27. |
| `gauge.thresholds[].from` | number | **required** | **From**. The value this color starts at. |
| `gauge.thresholds[].color` | color | **required** | **Color**. |
| `gauge.coloring` | one of `gradient`, `threshold` (By thresholds), `single` (One color) |  | **Coloring**. The gradient, the color of the threshold the value is in, or one color; by the thresholds where there are any, else one color where one is set. |
| `gauge.color` | color |  | **Color**. The gauge's one color. |
| `gauge.track` | color or `none` |  | **Unfilled part**. The part of the scale not filled. |
| `gauge.icon` | icon name |  | **Icon**. In the middle. |
| `gauge.iconColor` | color |  | **Icon color**. |
| `gauge.secondary` | object |  | **Second value**. A smaller value below the first. |
| `gauge.secondary.source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives a number or a level. *A style can't set it.* |
| `gauge.secondary.numberFormat` | number format | `0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `gauge.secondary.unit` | text | `""` | **Unit**. Shown after it. |
| `gauge.secondary.color` | color |  | **Color**. |
| `gauge.more` | list | `[]` | **More values**. For the rings style: a ring and a number each. *A style can't set it.* |
| `gauge.more[].source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives a number or a level. |
| `gauge.more[].numberFormat` | number format | `0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `gauge.more[].unit` | text | `""` | **Unit**. Shown after it. |
| `gauge.more[].color` | color |  | **Color**. |
| `gauge.more[].min` | number |  | **Min**. The gauge's when left out. |
| `gauge.more[].max` | number |  | **Max**. The gauge's when left out. |
| `gauge.look` | object |  | **Look**. Thickness, steps, sweep and the like, where the style has them. |
| `gauge.look.thickness` | number, 1 to 50 |  | **Thickness**. Of the arc, ring or bar, in percent of the gauge. |
| `gauge.look.steps` | whole number, 2 to 100 |  | **Steps**. How many ticks, blocks, cells or dots. |
| `gauge.look.sweep` | number, 90 to 360 |  | **Angle**. How far around the dial goes, in degrees (360 is a full circle). |
| `gauge.look.roundEnds` | `true` or `false` |  | **Round ends**. |
| `gauge.look.vertical` | `true` or `false` |  | **Upright**. A bar, cells or bullet standing up. |
| `gauge.look.numbers` | `true` or `false` |  | **Numbers**. On the scale, where the style has them. |
| `gauge.look.accent` | color |  | **Accent**. The needle, the knob, the glow, the fill. |
| `gauge.look.markSecond` | `true` or `false` |  | **Second value on the scale**. Also marks the second value, such as a set point, on the scale. |
| `sparkline` | object |  | **Trend**. Readings over time as a line below or behind the value. *A style can add it or take it away.* |
| `sparkline.source` | data source name |  | **Data source**. One of the tile's data sources, by name, that gives readings over time or a number. The value’s own when left out. *A style can't set it.* |
| `sparkline.fromHub` | `true` or `false` |  | **From the hub**. Use the history the Tilez Hub keeps of this value. Stays empty if the hub doesn’t log it. |
| `sparkline.period` | text |  | **Period**. How far back. Empty: the data source's own period, or 24 hours. |
| `sparkline.grouping` | text |  | **One point every**. Empty: chosen to fit the period. |
| `sparkline.func` | one of `mean` (The average), `min` (The lowest), `max` (The highest), `last` (The last), `sum` (The sum) |  | **Each point shows**. Empty: the data source's own calculation, or the average. |
| `sparkline.color` | color | `#ffffff` | **Color**. |
| `sparkline.lineWidth` | number, above 0 | `1` | **Line width**. In pixels. |
| `sparkline.fill` | `true` or `false` | `false` | **Fill**. The area below the line, fading out to the bottom. |
| `sparkline.height` | number, 5 to 100 |  | **Height**. In percent of the tile: 20 below the value, 100 behind it when left out. |
| `sparkline.placement` | one of `below` (Below the value), `behind` (Behind the value) | `below` | **Placement**. In a strip below the value, or across the whole tile behind it. |
| `styleRules` | list | `[]` | **Style rules**. Change how the tile looks when the value meets a condition. When several apply, the lowest one wins. |
| `styleRules[].when` | condition | **required** | **When**. A condition on the value, such as value > 10 or value >= 5 and value < 10. |
| `styleRules[].style` | object | `{}` | **Style**. How the tile looks while the condition is true. Its fields: [Tile style](../tile-style.md). |
| `styleRules[].caption` | text |  | **Caption**. Text below the value while the condition is true, such as Comfortable. |

## Built-in styles

The styles the app offers for it, after "Standard". [Style files](../style-files.md) says what they set.

- Unit below
- Trend below (wide)
- Spark behind (wide)
- Dial (square)
- Ring (square)
- Arc (square)
- Bar
- Spark

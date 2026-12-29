---
title: "Thermostat tile"
description: "The temperature and the set point, which a tap changes, with the thermostat's mode."
sidebar:
  order: 12
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

The temperature and the set point, which a tap changes, with the thermostat's mode.

In a dashboard file: `"type": "thermostat"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "thermostat",
    "label": "Living room",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
    "dataSource": { "connection": "demo", "params": { "device": "thermostat" } },
    "options": { "gauge": { "min": 15, "max": 25 } }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

It is set up one of two ways, each with its own options.

## A thermostat

One device that is a thermostat: its temperature, set point and mode together.

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Thermostat**. One of the tile's data sources, by name, that gives a thermostat. *A style can't set it.* |
| `numberFormat` | number format | `0.0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `min` | number |  | **Lowest**. The lowest it can be set to. Empty: the device's own, or 15. *A style can't set it.* |
| `max` | number |  | **Highest**. The highest it can be set to. Empty: the device's own, or 30. *A style can't set it.* |
| `step` | number, above 0 |  | **Step**. What − and + change a set point by. Empty: the device's own, or 0.5. *A style can't set it.* |
| `modes` | list | `[]` | **Allowed modes**. The modes the card offers, in this order. None: every mode the device names. *A style can't set it.* |
| `modes[].is` | one of `auto`, `heat`, `cool`, `off`, `other` |  | **Mode**. What this mode does. Empty: what its value says, such as heat. |
| `modes[].value` | text, number or `true` or `false` |  | **Value**. What the device calls it, if not auto, heat, cool or off. |
| `modes[].name` | text |  | **Name**. Shown on the card. Empty: the usual name. |
| `gauge` | object | `{}` | **Gauge**. The dial. |
| `gauge.min` | number | `10` | **From**. |
| `gauge.max` | number | `30` | **To**. |
| `gauge.colors` | gradient | `blue-yellow-red` | **Gradient**. Pick one, or make your own from two or more colors. |
| `gauge.thresholds` | list | `[]` | **Thresholds**. Colors that start at a value, such as yellow from 24 and red from 27. |
| `gauge.thresholds[].from` | number | **required** | **From**. The value this color starts at. |
| `gauge.thresholds[].color` | color | **required** | **Color**. |
| `gauge.coloring` | one of `gradient`, `threshold` (By thresholds), `single` (One color) |  | **Coloring**. The gradient, the color of the threshold the value is in, or one color; by the thresholds where there are any, else one color where one is set. |
| `gauge.color` | color |  | **Color**. The gauge's one color. |
| `gauge.track` | color or `none` |  | **Unfilled part**. The part of the scale not filled. |
| `gauge.look` | object |  | **Look**. Thickness, steps, sweep and the like, where the style has them. |
| `gauge.look.thickness` | number, 1 to 50 |  | **Thickness**. Of the arc, ring or bar, in percent of the gauge. |
| `gauge.look.steps` | whole number, 2 to 100 |  | **Steps**. How many ticks, blocks, cells or dots. |
| `gauge.look.sweep` | number, 90 to 360 |  | **Angle**. How far around the dial goes, in degrees (360 is a full circle). |
| `gauge.look.roundEnds` | `true` or `false` |  | **Round ends**. |
| `gauge.look.vertical` | `true` or `false` |  | **Upright**. A bar, cells or bullet standing up. |
| `gauge.look.numbers` | `true` or `false` |  | **Numbers**. On the scale, where the style has them. |
| `gauge.look.accent` | color |  | **Accent**. The needle, the knob, the glow, the fill. |
| `gauge.look.markSecond` | `true` or `false` |  | **Second value on the scale**. Also marks the second value, such as a set point, on the scale. |

## Separate values

A temperature and a set point, each from its own source, such as a sensor and a relay. A mode and a state can be added.

| Field | Type | Default | What |
|---|---|---|---|
| `temperature` | object | **required** | **Temperature**. The room's temperature. |
| `temperature.source` | data source name | **required** | **Temperature**. One of the tile's data sources, by name, that gives a number. *A style can't set it.* |
| `temperature.numberFormat` | number format | `0.0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `setpoint` | object | **required** | **Set point**. The temperature asked for, which a tap changes. For heating, where there is one for cooling too. |
| `setpoint.source` | data source name | **required** | **Set point**. One of the tile's data sources, by name, that gives a number. *A style can't set it.* |
| `setpoint.numberFormat` | number format | `0.0` | **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `setpoint.unit` | text | `""` | **Unit**. Shown after it. |
| `setpoint.through` | data source name |  | **Set through**. One of the tile's data sources, by name: a device that takes commands. For a value that is read in one place and set in another. *A style can't set it.* |
| `setpoint.command` | command name |  | **Command**. The command that changes the set point. Empty: the usual one. *A style can't set it.* |
| `setpoint.min` | number |  | **Lowest**. The lowest it can be set to. Empty: the device's own, or 15. *A style can't set it.* |
| `setpoint.max` | number |  | **Highest**. The highest it can be set to. Empty: the device's own, or 30. *A style can't set it.* |
| `cooling` | object |  | **Cooling set point**. For a system that heats and cools, with a set point for each. |
| `cooling.source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives a number. *A style can't set it.* |
| `cooling.through` | data source name |  | **Set through**. One of the tile's data sources, by name: a device that takes commands. For a value that is read in one place and set in another. *A style can't set it.* |
| `cooling.command` | command name |  | **Command**. The command that changes the cooling set point. Empty: the usual one. *A style can't set it.* |
| `cooling.min` | number |  | **Lowest**. The lowest it can be set to. Empty: the device's own, or 15. *A style can't set it.* |
| `cooling.max` | number |  | **Highest**. The highest it can be set to. Empty: the device's own, or 30. *A style can't set it.* |
| `step` | number, above 0 |  | **Step**. What − and + change a set point by. Empty: the device's own, or 0.5. *A style can't set it.* |
| `mode` | object |  | **Mode**. Such as heat or cool, shown above the temperature. It decides which set point applies. |
| `mode.source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives a text. *A style can't set it.* |
| `mode.through` | data source name |  | **Set through**. One of the tile's data sources, by name: a device that takes commands. For a value that is read in one place and set in another. *A style can't set it.* |
| `mode.command` | command name |  | **Command**. The command that changes the mode. None: the mode is only shown. *A style can't set it.* |
| `mode.modes` | list | `[]` | **Allowed modes**. The modes the card offers, in this order. None: every mode the device names. *A style can't set it.* |
| `mode.modes[].is` | one of `auto`, `heat`, `cool`, `off`, `other` |  | **Mode**. What this mode does. Empty: what its value says, such as heat. |
| `mode.modes[].value` | text, number or `true` or `false` |  | **Value**. What the device calls it, if not auto, heat, cool or off. |
| `mode.modes[].name` | text |  | **Name**. Shown on the card. Empty: the usual name. |
| `state` | object |  | **State**. What it is doing now, such as heating, shown as an icon. |
| `state.source` | data source name | **required** | **Data source**. One of the tile's data sources, by name, that gives a text or on or off. *A style can't set it.* |
| `state.onMeans` | one of `heating`, `cooling` | `heating` | **On means**. For a source that is on or off, such as a boiler's relay. |
| `state.values` | list | `[]` | **Values**. What the source's values mean, where they are not heating, cooling, idle, fan or off. |
| `state.values[].value` | text, number or `true` or `false` | **required** | **Value**. The value that means this state, such as 3. |
| `state.values[].is` | one of `heating`, `cooling`, `idle`, `fan`, `off` | **required** | **State**. |
| `gauge` | object | `{}` | **Gauge**. The dial. |
| `gauge.min` | number | `10` | **From**. |
| `gauge.max` | number | `30` | **To**. |
| `gauge.colors` | gradient | `blue-yellow-red` | **Gradient**. Pick one, or make your own from two or more colors. |
| `gauge.thresholds` | list | `[]` | **Thresholds**. Colors that start at a value, such as yellow from 24 and red from 27. |
| `gauge.thresholds[].from` | number | **required** | **From**. The value this color starts at. |
| `gauge.thresholds[].color` | color | **required** | **Color**. |
| `gauge.coloring` | one of `gradient`, `threshold` (By thresholds), `single` (One color) |  | **Coloring**. The gradient, the color of the threshold the value is in, or one color; by the thresholds where there are any, else one color where one is set. |
| `gauge.color` | color |  | **Color**. The gauge's one color. |
| `gauge.track` | color or `none` |  | **Unfilled part**. The part of the scale not filled. |
| `gauge.look` | object |  | **Look**. Thickness, steps, sweep and the like, where the style has them. |
| `gauge.look.thickness` | number, 1 to 50 |  | **Thickness**. Of the arc, ring or bar, in percent of the gauge. |
| `gauge.look.steps` | whole number, 2 to 100 |  | **Steps**. How many ticks, blocks, cells or dots. |
| `gauge.look.sweep` | number, 90 to 360 |  | **Angle**. How far around the dial goes, in degrees (360 is a full circle). |
| `gauge.look.roundEnds` | `true` or `false` |  | **Round ends**. |
| `gauge.look.vertical` | `true` or `false` |  | **Upright**. A bar, cells or bullet standing up. |
| `gauge.look.numbers` | `true` or `false` |  | **Numbers**. On the scale, where the style has them. |
| `gauge.look.accent` | color |  | **Accent**. The needle, the knob, the glow, the fill. |
| `gauge.look.markSecond` | `true` or `false` |  | **Second value on the scale**. Also marks the second value, such as a set point, on the scale. |

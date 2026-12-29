---
title: "Tilez weather"
description: "Current weather and forecasts from Tilez Cloud, each tile for its own place. Weather data by Open-Meteo.com (CC BY 4.0), in Belgium and the Netherlands from KNMI."
sidebar:
  order: 21
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Current weather and forecasts from Tilez Cloud, each tile for its own place. Weather data by Open-Meteo.com (CC BY 4.0), in Belgium and the Netherlands from KNMI.

In a dashboard file: a connection with `"driver": "casa-weather"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `weather`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "weather": { "driver": "casa-weather", "config": {} } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "forecast",
                    "label": "Weather",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "weather",
                        "params": { "lat": 50.85, "lon": 4.35, "read": "forecast" }
                    }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `units` | one of `metric`, `imperial` |  | **Units**. Metric (°C, km/h, mm) when empty, or imperial (°F, mph, in). |
| `lang` | text |  | **Language**. Of the descriptions, such as "light rain": en, nl, fr or de; English for any other. This device's language when empty. |
| `currentEvery` | number, above 0 |  | **Current conditions every**. Minutes; 15 when empty. |
| `forecastEvery` | number, above 0 |  | **Forecasts every**. Minutes; 30 when empty. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `lat` | number, -90 to 90 | **required** | **Latitude**. Such as 50.85. Hold the place in a map app. |
| `lon` | number, -180 to 180 | **required** | **Longitude**. Such as 4.35. Hold the place in a map app. |
| `read` | text | **required** | **Show**. The current conditions, or the forecast for the forecast tile. |
| `value` | text |  | **Value**. Which of the current conditions; all of them together when empty. |

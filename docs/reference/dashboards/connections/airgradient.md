---
title: "AirGradient"
description: "Air quality from an AirGradient sensor on your network."
sidebar:
  order: 1
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Air quality from an AirGradient sensor on your network.

In a dashboard file: a connection with `"driver": "airgradient"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `air`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "air": { "driver": "airgradient", "config": { "host": "192.168.1.90" } } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "CO₂",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": { "connection": "air", "params": { "attribute": "co2" } },
                    "options": { "unit": "ppm" }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `host` | text | **required** | **Address**. The sensor's address, such as 192.168.1.90. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `attribute` | text | **required** | **Value**. Which of the sensor's values. |

---
title: "Tilez Hub history"
description: "The values your Tilez Hub logs, now or over time, for graphs."
sidebar:
  order: 19
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

The values your Tilez Hub logs, now or over time, for graphs.

In a dashboard file: a connection with `"driver": "tilez-hub"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `history`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "history": { "driver": "tilez-hub", "config": {} } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "graph",
                    "label": "Living room, last 24 hours",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "history",
                        "params": { "value": "8a9ad835c5babbdc", "period": "24h" }
                    },
                    "options": {
                        "graph": {
                            "series": [
                                {
                                    "source": "primary",
                                    "color": "#ff9f43",
                                    "fill": "fade"
                                }
                            ],
                            "unit": "°C"
                        }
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
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `value` | text | **required** | **Value**. One of the values the Tilez Hub logs (its admin page, Data logging). |
| `func` | one of `last`, `mean` (Average), `min` (Lowest), `max` (Highest), `sum` (Total) |  | **Function**. Per interval, or over the whole period without Group by. The average when empty. |
| `period` | text |  | **Period**. A history over this long, such as 24h or 7d; the latest value when empty. |
| `grouping` | text |  | **Group by**. One value per interval, such as 15m or 1h; an interval without values repeats the one before. Empty: every value (grouped above 5000). |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

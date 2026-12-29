---
title: "EVCC"
description: "Chargers, vehicles, solar, grid and dynamic prices from evcc, and set its charging mode."
sidebar:
  order: 5
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Chargers, vehicles, solar, grid and dynamic prices from evcc, and set its charging mode.

In a dashboard file: a connection with `"driver": "evcc"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `evcc`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "evcc": { "driver": "evcc", "config": { "url": "http://192.168.1.30:7070" } }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Solar",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "evcc",
                        "params": { "part": "site", "value": "pvPower" }
                    },
                    "options": { "unit": "W" }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `url` | text | **required** | **Address**. The address of evcc, such as http://192.168.1.30:7070. |
| `password` | text |  | The admin password, only where EVCC asks for it. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

And one of two ways:

### A value

Any of evcc's values, such as a loadpoint's charging power.

| Field | Type | Default | What |
|---|---|---|---|
| `part` | text | **required** | **Part**. The site, the grid, a PV meter, a loadpoint, a vehicle, …. |
| `value` | text |  | **Value**. One of its values; all of them together when empty. |

### Prices

A tariff: the price now, the prices to come, the lowest.

| Field | Type | Default | What |
|---|---|---|---|
| `tariff` | text | **required** | **Tariff**. The grid price, the feed-in price, the planner's price, CO₂ or the solar forecast. |
| `read` | one of `rates` (The prices to come), `current` (The price now), `next` (The next price), `lowest` (The lowest), `highest` (The highest), `average` (The average) |  | **Show**. The prices to come when empty. |

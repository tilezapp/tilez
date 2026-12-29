---
title: "HomeWizard P1 meter"
description: "Power, energy and water use from your meter. Switch on Local API in the HomeWizard app first."
sidebar:
  order: 8
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Power, energy and water use from your meter. Switch on Local API in the HomeWizard app first.

In a dashboard file: a connection with `"driver": "homewizardp1"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `p1`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "p1": { "driver": "homewizardp1", "config": { "host": "192.168.1.70" } } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Power",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "p1",
                        "params": {
                            "tag": "device",
                            "tagValue": "power",
                            "attribute": "power"
                        }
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
| `host` | text | **required** | **Address**. The meter's address, such as 192.168.1.70. |
| `port` | whole number, 1 to 65535 |  | Leave it empty unless you changed it (80). |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `tag` | `device` | **required** | **Tag**. Readings are told apart by their device. |
| `tagValue` | text | **required** | **Meter**. The electricity meter, or the water meter connected to it. |
| `attribute` | text | **required** | **Value**. Which of the meter's values. |

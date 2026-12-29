---
title: "Philips Hue"
description: "Lights, rooms, zones, scenes and sensors of a Hue Bridge, with live updates."
sidebar:
  order: 14
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Lights, rooms, zones, scenes and sensors of a Hue Bridge, with live updates.

In a dashboard file: a connection with `"driver": "hue"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `hue`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "hue": {
            "driver": "hue",
            "config": { "host": "192.168.1.40", "key": "filled in when the bridge pairs" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "light",
                    "label": "Kitchen",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "hue",
                        "params": {
                            "kind": "light",
                            "item": "3f2c8e1a-5b7d-4c9e-8a1f-2d6b9c0e4a71"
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
| `host` | text | **required** | **Address**. The bridge's address, such as 192.168.1.40. |
| `key` | text |  | **Key**. Leave it empty. Press the button on the bridge, then Test the connection: Tilez fills it in. *A credential.* |
| `bridgeId` | text |  | **Bridge ID**. Filled in when you test the connection. Leave it as it is. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `kind` | text | **required** | **What**. A light, a room, a zone or a sensor. |
| `item` | text | **required** | **Which**. By its name on the bridge. |
| `value` | text |  | **Value**. What to show of it; the whole light for a light, a room or a zone when empty. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

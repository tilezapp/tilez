---
title: "Hubitat Elevation"
description: "Devices of a Hubitat hub, live, through its Maker API app."
sidebar:
  order: 11
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Devices of a Hubitat hub, live, through its Maker API app.

In a dashboard file: a connection with `"driver": "hubitat"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `hubitat`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "hubitat": {
            "driver": "hubitat",
            "config": {
                "host": "192.168.1.20",
                "appId": 12,
                "token": "your Maker API access token"
            }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Office",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "hubitat",
                        "params": { "device": "7", "attribute": "temperature" }
                    },
                    "options": { "numberFormat": "0.0", "unit": "°C" }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `host` | text | **required** | **Address**. The hub's address, such as 192.168.1.20. |
| `appId` | whole number, above 0 or text | **required** | **Maker API app ID**. The number after /apps/api/ in the Maker API app's links, in Hubitat under Apps. |
| `token` | text | **required** | **Access token**. In Hubitat's Maker API app: the part after access_token= in its links. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `device` | text | **required** | **Device**. One of the hub's devices that the Maker API app includes. |
| `attribute` | text |  | **Value**. Which of the device's values; all of them when empty. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

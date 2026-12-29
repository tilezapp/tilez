---
title: "Plugwise Anna"
description: "Thermostat and boiler readings from the Smile gateway."
sidebar:
  order: 15
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Thermostat and boiler readings from the Smile gateway.

In a dashboard file: a connection with `"driver": "anna"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `anna`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "anna": {
            "driver": "anna",
            "config": {
                "host": "192.168.1.80",
                "username": "smile",
                "password": "your Smile ID"
            }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "thermostat",
                    "label": "Living room",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "anna",
                        "params": { "tag": "device", "tagValue": "thermostat" }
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
| `host` | text | **required** | **Address**. The Smile gateway's address, such as 192.168.1.80. |
| `port` | whole number, 1 to 65535 |  | Leave it empty unless you changed it (80). |
| `username` | text |  | Usually smile. Only needed if the gateway asks you to log in. |
| `password` | text |  | The gateway's Smile ID, on its label. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `tag` | `device` | **required** | **Tag**. Readings are told apart by their device. |
| `tagValue` | text | **required** | **Device**. The thermostat, the water heater or the heat pump. |
| `attribute` | text |  | **Value**. One of the device's values. Empty: the whole device, which a thermostat tile can show. |

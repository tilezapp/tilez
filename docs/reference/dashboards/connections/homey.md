---
title: "Homey"
description: "Devices of a Homey Pro, live."
sidebar:
  order: 9
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Devices of a Homey Pro, live.

In a dashboard file: a connection with `"driver": "homey"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `homey`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "homey": {
            "driver": "homey",
            "config": { "host": "192.168.1.50", "key": "your API key" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Bedroom",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "homey",
                        "params": {
                            "device": "23ee9305-c992-494e-a448-10af1084532b",
                            "capability": "measure_temperature"
                        }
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
| `host` | text | **required** | **Address**. The Homey's address, such as 192.168.1.50. |
| `key` | text | **required** | **API key**. An API key, made in Homey's settings under API keys. *A credential.* |
| `homeyId` | text |  | **Homey ID**. Filled in when you test the connection, to find the Homey if its address changes. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `flow` | text |  | **Flow**. One of the Homey's flows, for a tap to start, in place of a device. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

And one of two ways:

### Device

A lamp, a sensor, a camera or another device.

| Field | Type | Default | What |
|---|---|---|---|
| `device` | text | **required** | **Device**. One of the Homey's devices, with its room. |
| `capability` | text |  | **Value**. One of the device's values, or a camera's video or picture. Empty: the whole device. |

### Variable

One of the Homey's Logic variables.

| Field | Type | Default | What |
|---|---|---|---|
| `device` | `variables` | **required** | Which kind it is. |
| `capability` | text | **required** | **Variable**. One of the Homey's Logic variables. |

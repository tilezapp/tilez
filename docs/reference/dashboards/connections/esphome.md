---
title: "ESPHome"
description: "Sensors, switches, lights, climate and covers of an ESPHome device, live; or read only, without a key."
sidebar:
  order: 4
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Sensors, switches, lights, climate and covers of an ESPHome device, live; or read only, without a key.

In a dashboard file: a connection with `"driver": "esphome"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `living-sensor`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "living-sensor": {
            "driver": "esphome",
            "config": { "host": "192.168.1.60", "key": "the key from the device’s YAML" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Living room",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "living-sensor",
                        "params": { "entity": "sensor/Temperature" }
                    },
                    "options": { "unit": "°C" }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `host` | text | **required** | **Address**. The device's address, such as 192.168.1.60. |
| `via` | one of `api` (Live (can switch and set)), `metrics` (Read only, without a key) |  | **Connection**. Read only needs prometheus: in the device's YAML, and updates every 15 seconds. |
| `port` | whole number, 1 to 65535 |  | Leave it empty unless you changed it (6053; 80 read only). |
| `key` | text |  | **Encryption key**. In the device's YAML, under api: encryption: key:. Leave it empty if the device has none. *A credential.* |
| `mac` | text |  | **MAC address**. Filled in when you test the connection. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `entity` | text | **required** | **Entity**. One of the device’s entities: its sensors, switches, lights, climates and covers. |

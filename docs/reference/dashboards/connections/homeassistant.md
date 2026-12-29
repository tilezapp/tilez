---
title: "Home Assistant"
description: "Lights, switches, sensors and more from Home Assistant, live, and control them."
sidebar:
  order: 7
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Lights, switches, sensors and more from Home Assistant, live, and control them.

In a dashboard file: a connection with `"driver": "homeassistant"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `home`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "home": {
            "driver": "homeassistant",
            "config": { "host": "192.168.1.10", "token": "your long-lived access token" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Outside",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "home",
                        "params": { "entity": "sensor.outdoor_temperature" }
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
| `host` | text | **required** | **Address**. Home Assistant's address, such as 192.168.1.10, or a web address such as https://ha.example.com. |
| `port` | whole number, 1 to 65535 |  | Leave it empty unless you changed it (8123). Not used with an https:// address. |
| `token` | text | **required** | **Access token**. A long-lived access token, made in your Home Assistant profile under Security. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `entity` | text | **required** | **Entity**. One of Home Assistant’s entities, with its area. |
| `attribute` | text |  | **Value**. One of its other values. Empty: its state, or the whole light or thermostat. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

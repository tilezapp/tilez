---
title: "MQTT"
description: "Values from any topic of an MQTT broker, live, and messages sent to one."
sidebar:
  order: 13
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Values from any topic of an MQTT broker, live, and messages sent to one.

In a dashboard file: a connection with `"driver": "mqtt"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `broker`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "broker": { "driver": "mqtt", "config": { "host": "192.168.1.20" } } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Bedroom",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "broker",
                        "params": {
                            "topic": "zigbee2mqtt/bedroom-sensor",
                            "value": "temperature"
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
| `host` | text | **required** | **Address**. The broker's address, such as 192.168.1.20. |
| `port` | whole number, 1 to 65535 |  | 1883 when empty. Encrypted connections (TLS, often port 8883) are not supported yet. |
| `username` | text |  | Only if your broker asks for one. |
| `password` | text |  | Goes with the username. *A credential.* |
| `topics` | text |  | **Topics to choose from**. What to list when you pick a topic, such as zigbee2mqtt/#, home/#; every topic when empty. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `topic` | text | **required** to show a value | **Topic**. The topic to show. Type it, or pick one that has sent something. |
| `value` | text |  | **Value**. For a topic that sends several values at once (JSON): one of them. |
| `staleAfter` | text |  | **Stale after**. Marks the value as old when nothing comes in for this long, such as 10m or 1h. |
| `setTopic` | text | **required** to send commands | **Command topic**. The topic a tap sends to, such as zigbee2mqtt/lamp/set. |
| `message` | text |  | **Message**. What is sent, with {value} where the value goes, such as {"setpoint": {value}}. Empty: the value in the shape it is read. |

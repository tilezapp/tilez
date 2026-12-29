---
title: "HTTP API"
description: "Values from any web address that answers with JSON or text, and requests sent to it."
sidebar:
  order: 10
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Values from any web address that answers with JSON or text, and requests sent to it.

In a dashboard file: a connection with `"driver": "http-api"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `my-api`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "my-api": {
            "driver": "http-api",
            "config": {
                "url": "https://my-api.com/v1/{location}/{room}",
                "headers": "Authorization: Bearer your token"
            }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Kitchen",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "my-api",
                        "params": {
                            "values": { "location": "home", "room": "kitchen" },
                            "path": "$.current.temperature"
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
| `url` | text | **required** | **Address**. The address to ask, such as https://my-api.com/v1/{room}. What is between { and } is filled in by each tile. |
| `headers` | text |  | **Headers**. Sent with every request. A token usually goes in one named Authorization, as Bearer and the token. *A credential.* |
| `key` | text |  | **Key**. For an API that wants its key in the address: write {key} there, and the key here. *A credential.* |
| `get` | `true` or `false` | `true` | **Allow GET**. Asks for something. Tiles that show a value need it. |
| `post` | `true` or `false` |  | **Allow POST**. Sends something, when you tap a tile. |
| `put` | `true` or `false` |  | **Allow PUT**. Changes something, when you tap a tile. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; 60 when empty. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `method` | text | **required** to send commands | **Method**. How the request is sent: GET, POST or PUT, of those the connection allows. |
| `values` | object |  | **Address**. What goes in the address, for each name between { and } in it. Where a tile sets a value, {value} stands for it. |
| `bodyType` | one of `json`, `text` (Plain text) | `json` | **Body is**. What the body holds. |
| `body` | text |  | **Body**. What the request sends along. It may be empty. Where a tile sets a value, {value} stands for it, such as {"setpoint": {value}}. |
| `path` | text | **required** to show a value | **Value**. The value to show: pick it from the answer, or type where it is, as JSONPath. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

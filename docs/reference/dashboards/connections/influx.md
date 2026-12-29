---
title: "InfluxDB"
description: "Values and graphs from an InfluxDB database."
sidebar:
  order: 12
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Values and graphs from an InfluxDB database.

In a dashboard file: a connection with `"driver": "influx"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `influx`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "influx": {
            "driver": "influx",
            "config": { "url": "http://192.168.1.20:8086", "database": "home" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "graph",
                    "label": "Solar, last 24 hours",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "influx",
                        "params": {
                            "measurement": "solar",
                            "field": "pv_power",
                            "where": [{ "tag": "inverter", "value": "roof" }],
                            "func": "mean",
                            "period": "24h",
                            "grouping": "1h",
                            "tz": "Europe/Brussels"
                        }
                    },
                    "options": {
                        "graph": {
                            "series": [
                                {
                                    "source": "primary",
                                    "color": "#ffcc00",
                                    "fill": "fade"
                                }
                            ],
                            "unit": "W"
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
| `url` | text | **required** | **Address**. InfluxDB's address, such as http://192.168.1.20:8086. |
| `org` | text |  | **Organization**. Your organization in InfluxDB, for InfluxDB 2 and later. |
| `database` | text |  | The database, or the bucket mapped to one. |
| `token` | text |  | **API token**. Only if your InfluxDB asks for one. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

And one of two ways:

### Measurement and field

A measurement and one of its fields, as a value or a history.

| Field | Type | Default | What |
|---|---|---|---|
| `measurement` | text | **required** | **Measurement**. What is measured. |
| `field` | text | **required** | **Field**. Which of its fields. |
| `where` | list |  | **Filters**. Only what has these tags, such as one room or one device. With more than one, all of them must hold. |
| `where[].tag` | text | **required** | **Tag**. One of the measurement's tags. |
| `where[].op` | one of `=` (Is), `!=` (Is not), `=~` (Matches), `!~` (Doesn't match) | `=` | **Condition**. |
| `where[].value` | text | **required** | **Value**. One of the tag's values. For Matches, a pattern, such as kitchen\|bedroom for either. |
| `func` | one of `last`, `mean` (Average), `min` (Lowest), `max` (Highest), `sum` (Total) |  | **Calculation**. Per interval, or over the whole period. Empty: the last value, or the average per interval. |
| `period` | text |  | **Period**. A history over this long, such as 24h or 7d; a single value when empty. |
| `grouping` | text |  | **Group by**. One value per interval, such as 1h or 1d; an interval without values repeats the one before. |
| `tz` | text |  | **Time zone**. Where the intervals start, such as Europe/Brussels; UTC when empty. |

### Query

An InfluxQL query of its own.

| Field | Type | Default | What |
|---|---|---|---|
| `query` | text | **required** | **Query**. An InfluxQL query. Tilez fills in dates written as {{…}}. |

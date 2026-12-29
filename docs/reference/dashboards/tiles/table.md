---
title: "Table tile"
description: "Columns and rows of values and texts."
sidebar:
  order: 11
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Columns and rows of values and texts.

In a dashboard file: `"type": "table"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "table",
    "label": "Outside today",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 1 },
    "dataSources": {
        "low": {
            "connection": "demo",
            "params": { "device": "weather-station", "value": "lowestToday" }
        },
        "high": {
            "connection": "demo",
            "params": { "device": "weather-station", "value": "highestToday" }
        }
    },
    "options": {
        "columns": [{ "label": "", "width": 2 }, { "label": "°C" }],
        "rows": [
            [
                "Lowest",
                { "source": "low", "numberFormat": "0.0", "color": "#4fb3ff" }
            ],
            [
                "Highest",
                { "source": "high", "numberFormat": "0.0", "color": "#ff8c00" }
            ]
        ]
    }
}
```

It shows the demo home: in a dashboard with the connection `"demo": { "driver": "demo", "config": {} }`, it works as it is. To show a device of your own, its data source names one of your connections, with the `params` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `columns` | list | **required** | **Columns**. |
| `columns[].label` | text | **required** | **Label**. At the top of the column. |
| `columns[].width` | number, above 0 | `1` | **Width**. Relative to the other columns. |
| `rows` | list of lists | **required** | **Rows**. A cell for each column. *A style can't set it.* |
| `rows[]` | list |  | **Row**. A cell for each column. |
| `rows[][]` | text or object |  | **Cell**. A text of its own, or a value. |
| `rows[][].source` | data source name | **required** | *Value:* **Data source**. One of the tile's data sources, by name, that gives a number. |
| `rows[][].numberFormat` | number format | `0` | *Value:* **Number format**. How the number is written, such as 1,234.5 or 21.4. |
| `rows[][].transform` | expression |  | *Value:* **Adjust the value**. A calculation, such as value/1000 to show W as kW, or ftoc(value) to show °F as °C. |
| `rows[][].color` | color |  | *Value:* **Color**. |
| `boldFirstRow` | `true` or `false` | `false` | **Bold first row**. The column labels in bold. |
| `rowLines` | one of `none`, `first` (Below the first row), `all` (Between all rows) | `none` | **Row lines**. Lines between the rows. |
| `columnLines` | one of `none`, `first` (After the first column), `all` (Between all columns) | `none` | **Column lines**. Lines between the columns. |

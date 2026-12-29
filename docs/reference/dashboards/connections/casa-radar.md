---
title: "Tilez radar"
description: "Weather radar of the past two hours, for the radar tile, from Tilez Cloud, without a key. Each tile has its own place and zoom, in Europe or the USA. Radar: KMI/RMI and EUMETNET OPERA, CC BY 4.0; NOAA/NWS."
sidebar:
  order: 20
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Weather radar of the past two hours, for the radar tile, from Tilez Cloud, without a key. Each tile has its own place and zoom, in Europe or the USA. Radar: KMI/RMI and EUMETNET OPERA, CC BY 4.0; NOAA/NWS.

In a dashboard file: a connection with `"driver": "casa-radar"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `radar`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": { "radar": { "driver": "casa-radar", "config": {} } },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "radar",
                    "label": "Rain",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "radar",
                        "params": { "lat": 50.85, "lon": 4.35, "zoom": 6 }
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
| `mapKey` | text |  | **Map key**. A free CARTO basemaps key (carto.com/basemaps), for CARTO’s dark map. Without one, OpenStreetMap’s map, darkened. *A credential.* |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `lat` | number, -90 to 90 | **required** | **Latitude**. Such as 50.85. Hold the place in a map app. |
| `lon` | number, -180 to 180 | **required** | **Longitude**. Such as 4.35. Hold the place in a map app. |
| `zoom` | whole number, 3 to 9 |  | **Zoom**. From 3 (a continent) to 9 (a city); 6 when empty. |
| `smooth` | `true` or `false` | `true` | **Smooth**. The rain drawn smooth rather than in blocks. |

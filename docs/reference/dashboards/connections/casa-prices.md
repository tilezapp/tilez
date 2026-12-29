---
title: "Tilez energy prices"
description: "Today's and tomorrow's electricity prices, as your contract charges them, from Tilez Cloud. Prices: Energy-Charts (Fraunhofer ISE), CC BY 4.0."
sidebar:
  order: 18
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Today's and tomorrow's electricity prices, as your contract charges them, from Tilez Cloud. Prices: Energy-Charts (Fraunhofer ISE), CC BY 4.0.

In a dashboard file: a connection with `"driver": "casa-prices"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `prices`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "prices": {
            "driver": "casa-prices",
            "config": {
                "zone": "BE",
                "slots": "quarter",
                "multiplier": 1.1,
                "markup": 0.02,
                "gridCosts": 0.12,
                "vat": 6
            }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "graph",
                    "label": "Electricity prices",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "prices",
                        "params": { "read": "rates", "window": "todayAndTomorrow" }
                    },
                    "options": {
                        "graph": {
                            "type": "bar",
                            "series": [{ "source": "primary", "color": "#4fb3ff" }],
                            "unit": "EUR/kWh",
                            "numberFormat": "0.000"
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
| `zone` | one of `AT` (Austria), `BE` (Belgium), `CH` (Switzerland), `CZ` (Czech Republic), `DE-LU` (Germany and Luxembourg), `DE-AT-LU` (Germany, Austria and Luxembourg), `DK1` (Denmark west), `DK2` (Denmark east), `FR` (France), `HU` (Hungary), `IT-North` (Italy north), `NL` (Netherlands), `NO2` (Norway south-west), `PL` (Poland), `SE4` (Sweden south), `SI` (Slovenia) | **required** | **Region**. Where you buy your electricity. |
| `slots` | one of `hour`, `quarter` (Quarter-hour) | **required** | **Prices per**. As your contract prices it. Its tariff sheet says “Belpex H” or “uur” per hour, and “Epex 15’”, “eSpot_15” or “kwartier” per quarter-hour. |
| `multiplier` | number |  | **Multiplier**. What the market price is multiplied by; 1 when empty. If your tariff sheet says “0.11 × Belpex”, type 1.1 (its number times 10). |
| `markup` | number |  | **Markup**. Added to it, in EUR/kWh; 0 when empty. |
| `gridCosts` | number |  | **Grid costs and levies**. Added to it, in EUR/kWh; 0 when empty. |
| `vat` | number, 0 to 100 |  | **VAT**. A percentage, on top of the whole; 0 when empty. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `read` | one of `rates` (The prices), `current` (The price now), `next` (The next price), `lowest` (The lowest), `highest` (The highest), `average` (The average) | **required** | **Show**. The prices, for a graph or a sparkline; the price now; the next price; the lowest, the highest or the average. |
| `window` | one of `today`, `tomorrow`, `todayAndTomorrow` |  | **Over**. The prices to come when empty; or today’s, tomorrow’s (once published, early afternoon), or both days. |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; the connection's setting when empty. |

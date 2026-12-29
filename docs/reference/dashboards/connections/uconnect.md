---
title: "Fiat, Jeep, Alfa Romeo, … (Uconnect)"
description: "Battery or fuel, range, charging and climate of cars with the Uconnect app; start charging, and switch the climate on or off."
sidebar:
  order: 6
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Battery or fuel, range, charging and climate of cars with the Uconnect app; start charging, and switch the climate on or off.

In a dashboard file: a connection with `"driver": "uconnect"`, its settings in `config`, and what a data source of it reads in that data source's `params` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).

## Example

A dashboard with a connection of this driver, named `car`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of `params` are picked from what the connection lists; ids in the example are made up.

```json
{
    "schemaVersion": 4,
    "connections": {
        "car": {
            "driver": "uconnect",
            "config": { "email": "you@example.com", "password": "your password" }
        }
    },
    "screens": [
        {
            "name": "Home",
            "tiles": [
                {
                    "type": "value",
                    "label": "Battery",
                    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
                    "dataSource": {
                        "connection": "car",
                        "params": { "vehicle": "ZFAEFAC39MX000001", "value": "soc" }
                    },
                    "options": { "unit": "%" }
                }
            ]
        }
    ]
}
```

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `brand` | one of `FIAT_EU` (Fiat, Europe), `FIAT_US`, `FIAT_CANADA`, `FIAT_ASIA`, `ALFA_ROMEO_EU` (Alfa Romeo, Europe), `ALFA_ROMEO_US_CANADA` (Alfa Romeo, US and Canada), `ALFA_ROMEO_ASIA`, `JEEP_EU` (Jeep, Europe), `JEEP_US`, `JEEP_ASIA`, `MASERATI_EU` (Maserati, Europe), `MASERATI_US_CANADA` (Maserati, US and Canada), `MASERATI_ASIA`, `CHRYSLER_US`, `CHRYSLER_CANADA`, `DODGE_US`, `RAM_US` |  | **Brand and region**. The app you log in to, and its region; Fiat, Europe when empty. Your cars of every brand are listed. |
| `email` | text | **required** | **Email**. The email you log in to the brand’s app with (Fiat, Jeep, Alfa Romeo, …). |
| `password` | text | **required** | **Password**. The password of that login. *A credential.* |
| `pin` | text |  | **PIN**. The app's four-digit PIN, to start charging or the climate. Without it, Tilez only shows the car's data. *A credential.* |
| `refreshInterval` | number, above 0 |  | **Refresh every**. Seconds; 600 when empty. |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `vehicle` | text | **required** | **Car**. One of the account’s cars. |
| `value` | text |  | **Value**. The battery, the range, fuel, climate, …; all of them together when empty. |

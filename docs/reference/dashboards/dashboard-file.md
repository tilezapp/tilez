---
title: "The dashboard file"
description: "Everything a dashboard file holds: its connections, grid, screens and tiles."
sidebar:
  order: 1
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

A dashboard is one JSON file. It holds the connections to your devices and services, with their settings and credentials, the grid, and the screens with their tiles. The app writes it when you edit a dashboard; you can also write it or change it by hand, for example on a server's admin page.

A field without a default may be left out. The app leaves out a value that equals its default when it saves.

```json
{
    "schemaVersion": 4,
    "connections": {
        "home": {
            "driver": "homeassistant",
            "config": { "host": "192.168.1.10", "token": "your long-lived access token" }
        }
    },
    "grid": { "columns": 4 },
    "background": "#000000",
    "tileStyles": [{ "style": { "radius": 12 } }],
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
                    "options": {
                        "numberFormat": "0.0",
                        "unit": "°C",
                        "gauge": { "min": -10, "max": 35 }
                    }
                }
            ]
        }
    ]
}
```

## Connections and data sources

A **connection** is one device or service that the dashboard gets its data from: a Home Assistant, a P1 meter, a Hue Bridge, Tilez Cloud's weather. It is in the dashboard's `connections`, under a name of your choice (`home` in the example above). It says which `driver` talks to it and, in `config`, how to reach it: its address, a key or a password. It is written once, however many tiles use it.

A **data source** is one thing a tile shows, from a connection. It is in the tile: the connection's name, and in `params` what to show of it, such as an entity, a device and one of its values, a meter reading or a query. Which `params` a connection takes depends on its driver: see the driver's page under [Connections](#connections). The tile in the example shows the Home Assistant entity `sensor.outdoor_temperature`, from the connection `home`.

- **Many tiles, one connection:** every tile that reads the same device names the same connection, each with a data source of its own. To move them all to another address or key, change only the connection.
- **One tile, several data sources:** a tile with one data source gives it as `dataSource`. A tile that reads more, such as a solar tile or a graph with several lines, names each in `dataSources`, and its options say which name is used for what, such as `"load": "use"` in the [solar tile](tiles/solar.md)'s example. `dataSource` is short for the data source named `primary`, which is also the name an option takes when it is left out.
- **No data source:** a text, or a video with the camera's address in its options, needs none.
- **How often:** a data source is read every `refreshInterval` seconds: its own, else its connection's, else the driver's own pace.
- **Commands:** a tile that changes something, such as a light, a switch or a thermostat, sends its command through its data source's connection, to the device that data source reads.

In the editor you pick a connection and then, from what it lists, what to show: the editor writes the data source.

## Tile styles

How tiles look is set in one list, `tileStyles`. Each entry has a [tile style](tile-style.md) (`style`: the background, border, title and the like) and `options` of one tile type, and may have a `name` and a `type`:

- **neither:** the style of every tile and group;
- **a `type`:** the style of every tile of that type (`group` for groups);
- **a `name`:** a style to pick, for its `type`, or for every type without one (then a tile style only). A tile has it by its `styleName`.

```json
[
    { "style": { "radius": 12, "background": "#1a2131" } },
    {
        "type": "switch",
        "style": { "titleAlign": "left" },
        "options": { "onIcon": "mug-hot" }
    },
    {
        "name": "Coffee",
        "type": "switch",
        "style": { "background": "#2a1d10" },
        "options": { "offIcon": "mug-saucer" }
    }
]
```

For each tile, the entries that apply to it are applied **top to bottom**: those without a name for every tile or for its type, and the named one its `styleName` names, each over the ones before it, value by value. The tile's own `style` and `options` come last, over all of them. Under everything are the app's defaults. With the list above, every switch has its title at the left and a mug when on; a switch with `"styleName": "Coffee"` also has a brown background and a saucer when off.

- **Linked, not copied:** a tile follows the list. Change an entry, and every tile it applies to changes, except where the tile sets that value itself.
- **One rule for every entry:** an entry is written as a tile's `style` and `options` are, and what it sets is what the tiles it applies to start from, named or not. It can set any option of its type except the tile's data sources, the commands it sends and what they send, and credentials; each type's page marks those.
- **`null`** takes away what the entries above set, so that the app's default shows: `"unitPosition": null`. In a tile's own `options`, it takes away what the list gives that tile.
- **In the editor:** Dashboard style sets the style of every tile; a tile's dialog picks a named style, saves one ("Save as style…"), or makes its look that of its type ("Use for every …"). A built-in or library style picked is added to the list, so that the dashboard has it on every device. The order of the entries is for writing the file by hand: the editor keeps the defaults above the named styles.

### A value tile's gauge and sparkline

They follow the same rule. A tile with `"gauge": { … }` has a gauge, so an entry with `"gauge": { … }` gives one to every tile it applies to, with those settings; `"gauge": null` takes it away. The same for `sparkline`.

```json
[
    { "type": "value", "options": { "gauge": { "colors": "blue-yellow-red" } } },
    {
        "name": "Plain",
        "type": "value",
        "options": { "gauge": null, "sparkline": null }
    }
]
```

With this list, every value tile has a gauge from 0 to 100, blue to red, unless it sets its own range. A tile with `"styleName": "Plain"` has neither a gauge nor a sparkline, and so has a tile with `"gauge": null` in its own `options`.

## The file

| Field | Type | Default | What |
|---|---|---|---|
| `schemaVersion` | `4` | **required** | **Schema version**. The version of this format; the app moves an older file up to it. |
| `connections` | object by name | `{}` | **Connections**. The devices and services the tiles get their data from, by name, with their settings and credentials. |
| `connections.<name>.driver` | text | **required** | **Driver**. The built-in driver, for example influx or anna. Which there are: [Connections](#connections). |
| `connections.<name>.config` | object | **required** | **Settings**. The driver's own settings, its credentials included. Which settings a driver has: its page under [Connections](#connections). |
| `grid` | object |  | **Grid**. The grid of every screen. |
| `grid.columns` | whole number, at least 1 |  | **Columns**. Across the width; left out, 4 when rows is left out too, else 48. |
| `grid.rows` | whole number, at least 1 |  | **Rows**. The grid fills the screen with them; left out, the grid is as tall as its tiles and scrolls, a row as high as a column is wide. |
| `grid.margin` | number, at least 0 |  | **Margin**. From the screen's edges, in pixels. |
| `grid.spacing` | number, at least 0 |  | **Spacing**. Between tiles, in pixels. |
| `background` | color |  | **Background**. Behind every screen's tiles; black when left out. |
| `tileStyles` | list |  | **Tile styles**. Defaults for every tile or a type's, and named styles to pick; applied top to bottom, each over the ones before. |
| `tileStyles[].name` | text |  | **Name**. A style to pick, by this name; left out: a default. |
| `tileStyles[].type` | one of `value`, `graph`, `solar`, `thermostat`, `video`, `image`, `light`, `switch`, `action`, `table`, `status`, `forecast`, `radar`, `text`, `clock`, `group` |  | **Tile type**. The tiles it is for; left out: every tile and group. |
| `tileStyles[].shape` | one of `wide`, `square`, `tall` |  | **Shape**. A named style's: the tile shape it is made for; left out: any. |
| `tileStyles[].style` | object | `{}` | **Tile style**. Any of a tile style's properties. Its fields: [Tile style](tile-style.md). |
| `tileStyles[].options` | object | `{}` | **Options**. Options of its tile type, as a tile's options nest them, but none that names a data source, a command or a credential; null puts one back to its default. Which options a type has: its page under [Tiles](#tile-types), where those a style can't set are marked. |
| `screens` | list | **required** | **Screens**. At least one; the first is shown first. |
| `screens[].name` | text | **required** | **Name**. In the side menu; a tap can go to the screen by its name. |
| `screens[].icon` | icon name |  | **Icon**. In the side menu, by its name in the icon set. |
| `screens[].tiles` | list | **required** | **Tiles**. Its tiles and groups. Each is a tile, below, or a [group](#groups). |

## Every tile

What every tile has, besides its `type` and `options`, which are on the page of its type.

| Field | Type | Default | What |
|---|---|---|---|
| `id` | name |  | **Id**. Unique in the dashboard; from its place in the file when left out. |
| `label` | text |  | **Title**. |
| `titleIcon` | icon name |  | **Icon**. By its name in the icon set. |
| `layout` | object | **required** | **Place**. On the dashboard's grid. |
| `layout.x` | whole number, at least 1 | **required** | **Column**. Where it starts, from 1 at the left. |
| `layout.y` | whole number, at least 1 | **required** | **Row**. Where it starts, from 1 at the top. |
| `layout.width` | whole number, at least 1 | **required** | **Width**. In columns. |
| `layout.height` | whole number, at least 1 | **required** | **Height**. In rows. |
| `dataSource` | object |  | **Data source**. The tile's one data source: short for dataSources.primary. |
| `dataSource.connection` | name | **required** | **Connection**. The name of one of the dashboard's connections. |
| `dataSource.refreshInterval` | number, above 0 |  | **Refresh interval**. Seconds between updates; the driver's own when left out. |
| `dataSource.params` | object | `{}` | **What to show**. The driver's own: a device, an attribute, a query. What to show, in the driver's own terms: its page under [Connections](#connections). |
| `dataSources` | object by name | `{}` | **Data sources**. The tile's data sources by name, which its options name. |
| `dataSources.<name>.connection` | name | **required** | **Connection**. The name of one of the dashboard's connections. |
| `dataSources.<name>.refreshInterval` | number, above 0 |  | **Refresh interval**. Seconds between updates; the driver's own when left out. |
| `dataSources.<name>.params` | object | `{}` | **What to show**. The driver's own: a device, an attribute, a query. What to show, in the driver's own terms: its page under [Connections](#connections). |
| `style` | object |  | **Style**. Over the dashboard's tile style. Its fields: [Tile style](tile-style.md). |
| `styleName` | text |  | **Style name**. The style picked for it, only to show it: the tile keeps its own style and options. |
| `tap` | object |  | **Tap**. What a tap does, for tile types without a tap of their own; an action tile goes to a screen with it. One of: “Go to a screen”, “Send a command”. |
| `tap.kind` | `screen` | **required** | *Go to a screen:* Which kind it is. |
| `tap.screen` | text | **required** | *Go to a screen:* **Screen**. The screen a tap goes to. |
| `tap.kind` | `command` | **required** | *Send a command:* Which kind it is. |
| `tap.source` | data source name | **required** | *Send a command:* **Data source**. One of the tile's data sources, by name: a device that takes commands. |
| `tap.command` | command name | **required** | *Send a command:* **Command**. What a tap sends to the device. |
| `tap.argument` | text, number or `true` or `false` |  | *Send a command:* **Argument**. Sent with the command, if it takes one. |

## Groups

A group is a box with a title, drawn behind the other tiles of its screen: lay it under tiles that belong together. It holds no tiles itself. A new group gets a frame and no background (`"style": { "background": "none", "border": "#3a3a3a", "borderWidth": 1 }`).

| Field | Type | Default | What |
|---|---|---|---|
| `type` | `group` | **required** | Which kind it is. |
| `id` | name |  | **Id**. Unique in the dashboard; from its place in the file when left out. |
| `label` | text |  | **Title**. |
| `titleIcon` | icon name |  | **Icon**. By its name in the icon set. |
| `layout` | object | **required** | **Place**. On the dashboard's grid. |
| `layout.x` | whole number, at least 1 | **required** | **Column**. Where it starts, from 1 at the left. |
| `layout.y` | whole number, at least 1 | **required** | **Row**. Where it starts, from 1 at the top. |
| `layout.width` | whole number, at least 1 | **required** | **Width**. In columns. |
| `layout.height` | whole number, at least 1 | **required** | **Height**. In rows. |
| `style` | object |  | **Style**. Over the dashboard's tile style. Its fields: [Tile style](tile-style.md). |
| `styleName` | text |  | **Style name**. The style picked for it, only to show it: the tile keeps its own style and options. |

## Tile types

| Type | Tile | What |
|---|---|---|
| `value` | [Value](tiles/value.md) | A number with its unit, optionally on a gauge or with a graph. |
| `light` | [Light](tiles/light.md) | A light that a tap switches on or off. |
| `switch` | [Switch](tiles/switch.md) | A device that a tap switches on or off, such as a socket. |
| `status` | [Status or mode](tiles/status.md) | A state, such as a thermostat’s or a charger’s mode, as text or an icon. A tap can change it. |
| `text` | [Text](tiles/text.md) | Your own text, such as a note, or a device’s state in words. |
| `clock` | [Clock](tiles/clock.md) | The time and the date, here or in another time zone, in figures or on a dial. |
| `action` | [Action](tiles/action.md) | A button that sends one command, starts a flow or a scene, or goes to another screen. |
| `forecast` | [Weather forecast](tiles/forecast.md) | The weather for the next hours, days or week. |
| `radar` | [Radar](tiles/radar.md) | Rain of the past two hours on a map, as an animation (from the weather institutes). |
| `graph` | [Graph](tiles/graph.md) | Values over time, as lines or bars. |
| `table` | [Table](tiles/table.md) | Columns and rows of values and texts. |
| `thermostat` | [Thermostat](tiles/thermostat.md) | The temperature and the set point, which a tap changes, with the thermostat's mode. |
| `solar` | [Solar](tiles/solar.md) | The flow of power between solar panels, the grid, a battery and the house. |
| `video` | [Camera](tiles/video.md) | Live video from a camera. |
| `image` | [Image](tiles/image.md) | A still picture, such as a camera’s snapshot. |

## Connections

A connection's `driver` says what it connects to; its page says which settings go in its `config`, and what a data source of it reads in `params`.

| Driver | Connects to | What |
|---|---|---|
| `airgradient` | [AirGradient](connections/airgradient.md) | Air quality from an AirGradient sensor on your network. |
| `ambient-weather` | [Ambient Weather](connections/ambient-weather.md) | Readings an Ambient Weather station pushes to your Tilez Hub (its Customized upload), in metric and US units. Only on a Tilez Hub. |
| `demo` | [Demo home](connections/demo.md) | A simulated home: lights, climate, solar and a battery, meters, a car charger, the weather and prices, without any device. |
| `esphome` | [ESPHome](connections/esphome.md) | Sensors, switches, lights, climate and covers of an ESPHome device, live; or read only, without a key. |
| `evcc` | [EVCC](connections/evcc.md) | Chargers, vehicles, solar, grid and dynamic prices from evcc, and set its charging mode. |
| `uconnect` | [Fiat, Jeep, Alfa Romeo, … (Uconnect)](connections/uconnect.md) | Battery or fuel, range, charging and climate of cars with the Uconnect app; start charging, and switch the climate on or off. |
| `homeassistant` | [Home Assistant](connections/homeassistant.md) | Lights, switches, sensors and more from Home Assistant, live, and control them. |
| `homewizardp1` | [HomeWizard P1 meter](connections/homewizardp1.md) | Power, energy and water use from your meter. Switch on Local API in the HomeWizard app first. |
| `homey` | [Homey](connections/homey.md) | Devices of a Homey Pro, live. |
| `http-api` | [HTTP API](connections/http-api.md) | Values from any web address that answers with JSON or text, and requests sent to it. |
| `hubitat` | [Hubitat Elevation](connections/hubitat.md) | Devices of a Hubitat hub, live, through its Maker API app. |
| `influx` | [InfluxDB](connections/influx.md) | Values and graphs from an InfluxDB database. |
| `mqtt` | [MQTT](connections/mqtt.md) | Values from any topic of an MQTT broker, live, and messages sent to one. |
| `hue` | [Philips Hue](connections/hue.md) | Lights, rooms, zones, scenes and sensors of a Hue Bridge, with live updates. |
| `anna` | [Plugwise Anna](connections/anna.md) | Thermostat and boiler readings from the Smile gateway. |
| `renson` | [Renson Healthbox](connections/renson.md) | Air flow, temperature, humidity, CO₂ and VOC per room of a Renson Healthbox 3.0, and each room's boost. |
| `webserver` | [Sent to the hub](connections/webserver.md) | Values a device sends to your Tilez Hub over the web. Only on a Tilez Hub. |
| `casa-prices` | [Tilez energy prices](connections/casa-prices.md) | Today's and tomorrow's electricity prices, as your contract charges them, from Tilez Cloud. Prices: Energy-Charts (Fraunhofer ISE), CC BY 4.0. |
| `tilez-hub` | [Tilez Hub history](connections/tilez-hub.md) | The values your Tilez Hub logs, now or over time, for graphs. |
| `casa-radar` | [Tilez radar](connections/casa-radar.md) | Weather radar of the past two hours, for the radar tile, from Tilez Cloud, without a key. Each tile has its own place and zoom, in Europe or the USA. Radar: KMI/RMI and EUMETNET OPERA, CC BY 4.0; NOAA/NWS. |
| `casa-weather` | [Tilez weather](connections/casa-weather.md) | Current weather and forecasts from Tilez Cloud, each tile for its own place. Weather data by Open-Meteo.com (CC BY 4.0), in Belgium and the Netherlands from KNMI. |

How to write colors, gradients, number formats, transforms and conditions: [Values](values.md).

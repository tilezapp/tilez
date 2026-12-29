# Browser checks

A UI change is checked in Chrome through a local Tilez Hub, with real mouse and key events, as a computer without touch (the owner, 2026-10-17: a bug that scripted clicks in Electron had missed). This kit does the setup, so that a check only writes its steps.

## Rules

- **Never a hub or devices in use.** The server here is local, with scratch data; a hub is the stand-in below, on 127.0.0.1. Never change the test dashboards `main` and `main-phone` (CLAUDE.md, "GitHub issues").
- **Real input only:** `page.click` (a mouse move, press and release at the element's centre), `page.type`, `page.press`. Never `element.click()` or setting a field's value from a script.
- **Change no repository files** for a check: the dashboard, the hub's config and the steps go in a scratch folder (or copy `example/`).
- **End with `stop.mjs`.** It deletes the scratch data and the browser profile (they hold the dashboard and its credentials) and keeps the screenshots and logs.
- Never print tokens or keys. A check's dashboard has made-up ones.

## Use

```sh
node scripts/browser-check/start.mjs --dashboard <dashboard.json> [--hub <hub.json>] [--size 1600x1000] [--scale 1] [--touch] [--first-start] [--admin-password <password>] [--home-network] [--no-build]
node scripts/browser-check/step.mjs <steps.mjs>      # as often as needed; edit the file and run it again
node scripts/browser-check/stop.mjs
```

With `--dir` given to `start.mjs`, give the same `--dir` to `step.mjs` and `stop.mjs`: they find the session there.

With `--scale 2`, Chrome runs at a device scale of 2: the page is `--size`, and its screenshots and screencast have twice the pixels each way, as a display's page in the hub (displays.md DY-20).

- `start.mjs` builds the app and the server (`--no-build` uses the builds there are), puts the dashboard on a local server as `main` (`--name` for another), starts the hub stand-in, the server (`http://localhost:8180`, without a proxy, pairing open; the page opens at `/dash`, the browser's own dashboard, as `/` lists the server's dashboards), headless Chrome (`--headed` to watch) and a session that holds the page. It returns once the browser has chosen the dashboard on its first start and the tiles show: a few seconds after the build. With `--first-start` it stops at the first start's page instead, the dashboard listed but not chosen, for a check of that page. With `--admin-password <password>` (a made-up one) the hub has an admin password, set with its command line (hub-pairing.md HP-5): the dashboard shows as without it, and its admin page asks for the password (`/signin`, the field `#password`). Pairing is open, a new hub's default; a check of another mode sets it on the admin page, or with `node apps/tilez-hub/dist/cli.cjs pairing code` and the check's `CASA_DATA`. With `--home-network` the server serves the home network too, as a hub does by default: a display on the Wi-Fi reaches it at this machine's address and port 8180 (displays.md); the firewall must let Node in. Otherwise it serves this machine only.
- **Not for Safari:** at `http://localhost`, without a proxy, the hub's session cookie is Secure, which Chrome keeps there and Safari does not: Safari pairs, but its page stays blank. A check in Safari uses a hub at the machine's address on the home network, with its default proxy addresses, as the Mac does (results).
- The check's folder is `casa-browser-check` in the temporary folder (`--dir` for another): `server.log`, `hub.log` (each request to the stand-in), `errors.log` (the page's console errors and exceptions), `shots/`.
- `example/` is a whole check: a dashboard with taps (tiles spec §6), a hub with three devices, and steps. Try it: `start.mjs --dashboard scripts/browser-check/example/dashboard.json --hub scripts/browser-check/example/hub.json`, then `step.mjs scripts/browser-check/example/steps.mjs`.

## The dashboard

A dashboard file as the app writes it (`schemaVersion` 4; docs/dashboard-schema.md, `packages/model/dashboard.schema.json`). For a hub, a connection `{ "driver": "hubitat", "config": { "host": "127.0.0.1:8099", "appId": 1, "token": "made-up" } }`: the stand-in answers on that port, and `start.mjs` lets the server's bridge reach 127.0.0.1 (`CASA_NET_ALLOW`), which it refuses otherwise; a check's own stand-in on 127.0.0.1 (a Hue bridge, say) is reached too, without `--hub`. Tiles read a device as `"params": { "device": "7", "attribute": "level" }`; a light, a switch or a command needs only the device.

**A whole home without a stand-in:** a connection `{ "driver": "demo", "config": {} }`, the demo driver (spec): lights, plugs, a thermostat, solar, a battery, meters, a charger, the weather and prices, with commands, and no network. Its values follow the clock; `"clock": "12:30"` fixes the time of day. Use the stand-in where a check must see the requests a driver sends.

## The hub stand-in (`hubitat_stub.mjs`)

What the Hubitat driver asks of a Maker API, from a list of devices:

```json
{ "port": 8099, "appId": 1, "devices": [
  { "id": "7", "label": "Doorbell button", "attributes": { "level": 42 }, "commands": ["push", "setLevel"] },
  { "id": "9", "label": "Broken", "commands": ["push"], "fails": true }
] }
```

Commands are logged and answered; `on`/`off` set `switch` and `setLevel` sets `level`, so tiles follow. A device with `"fails": true` answers 500 to its commands. For a connection whose reads fail too (a tile's warning mark that stays), point it at a port on 127.0.0.1 where nothing listens.

## A stand-in ESPHome device (`esphome_stub.mjs`)

For the ESPHome driver (spec §4): `node scripts/browser-check/esphome_stub.mjs <log file> [--port 16053] [--key <base64>] [--every 5]` serves the native API on 127.0.0.1, plain, or encrypted with `--key` (a made-up 32-byte key). It is a Raspberry Pi Pico W with a temperature sensor, as recorded (entities Temperature, Humidity, Dew Point, WiFi Signal, Uptime, and a Restart button) under the name "Stand-in Temp Sensor"; its temperature goes up by 0.1 °C every `--every` seconds, from 24.6, so a tile shows live updates. The log has each message a client sends, by type number. A connection reads it as `{ "driver": "esphome", "config": { "host": "127.0.0.1", "port": 16053, "key": "<the same key>" } }` and a tile as `"params": { "entity": "sensor/Temperature" }`. Stop it when done. It needs Node 23.6 or later: it runs the TypeScript of the driver's test device. `--provisionable` instead of `--key`: a device without a key yet, which takes one a client gives it (the setup flow's "Give it a key").

**Real ESPHome devices on the network** are listed by the setup flow's Find step (mDNS), and with exactly one found, the flow goes straight on and connects to it. Start the kit with `CASA_NET_DENY='0.0.0.0/0,::/0'` in its environment: the hub's bridge then reaches only 127.0.0.1 (the kit's `CASA_NET_ALLOW` wins), and that connection is refused. Type `127.0.0.1` as the stand-in's address, which on port 6053 (`--port 6053`) needs no port.

`start.mjs` waits for a tile: a check of an empty dashboard gives it one, such as a clock.

## A stand-in camera (`rtsp_replay.mjs`)

For a video tile: `node scripts/browser-check/rtsp_replay.mjs [--port 8554] [--fixture c1-h264]` serves `rtsp://127.0.0.1:8554/stream`, a session of `packages/video/test/fixtures` (a test pattern, made by `scripts/make-video-fixtures.mjs`) in a loop, at its own pace: `c1-h264` (H.264, 1024×576), or `c2-h265` (H.265, 1280×720) with `--fixture c2-h265`; `--file <path>` replays a recording elsewhere (its path without `.json` or `.rtsp.bin`). Two cameras at once: two of them, on two ports. `--host 0.0.0.0` serves the home network too, for a phone's app (`rtsp://<this machine's address>:8554/stream`); the firewall must let Node in. A browser that cannot decode H.265 shows "Not playing: this device cannot play H.265 video" on the `c2-h265` one; headless Chrome on this machine decodes it. A tile `{ "type": "video", "options": { "url": "rtsp://127.0.0.1:8554/stream" } }` plays it; the server reaches it through `CASA_NET_ALLOW`, as the hub stand-in. Stop it when done. Diagnostics → Engine and network tests plays it too, in a mode chosen there (`mse` forces MediaSource, also where the page has `VideoDecoder`).

## Steps

A steps file is a module whose default export gets the page and returns what was seen, as JSON:

```js
export default async function ({ page, find, check }) {
  await page.click(find.tile('To garden'), { wait: 500 });
  return { screen: await check.screen(), requests: check.hubLog(), errors: check.errors() };
}
```

**`page`** (`cdp.mjs`):
- `click(finder, { wait = 300, timeout })`: waits for the element, scrolls it into view, clicks its centre, waits `wait` ms. `clickAt(x, y)`.
- `type(text)`, `press('Enter' | 'Escape' | 'Backspace' | 'Tab' | 'ArrowUp' | 'ArrowDown')`, `selectAll()` (then typing replaces a field's text).
- `evaluate(expression)`, `waitFor(expression, { timeout })`, `box(finder)`.
- `resize(width, height, mobile, deviceScaleFactor)` then `reload()` for a phone (390 × 844) or a tablet (only with `mobile` true does the page's `screen` follow: with `--size` alone it stays headless Chrome's 800 × 600, so the app does not take it for a phone, settings.md AP-9); `screenshot(file)`; `send(method, params)` for any DevTools call.

**`find`**, expressions for an element:
- `tile(label)`: a tile by its title (`data-tile-label`; titles are drawn on a canvas);
- `label(name)`: by `aria-label` (the menu's buttons: `Edit`, `Settings`; the tile toolbar's; inputs such as `Screen name`);
- `text(text)`: a button, row or option whose text starts so, **in the topmost open dialog** when one is open (a screen named "Solar" behind a dialog row "Solar" is not taken);
- `dialog()`, `css(selector)`.

**`check`**: `screen()` (the screen shown), `hubLog()`, `errors()`, `dashboard()` (the file on the server, after Save), `shot(name)` (`shots/<name>.png`), `sleep(ms)`, `dir`.

## Good to know

- The page is a computer without touch (`maxTouchPoints` 0) unless `--touch`: this machine has a touchscreen, and Chakra/zag behave differently on one. It also always has the focus.
- Edit mode: the menu's `Edit` button; a tap selects a tile, and its toolbar has `Edit` (the pen) among others. `Save` and `Cancel` are in the menu. A tile dialog's rows open screens of their own; `Done` closes it.
- The browser keeps its own copy of the dashboard: a change to the file on the server shows after Settings → "Reload dashboard".
- Say in the worklog what was run this way (Chrome, sizes, touch or not) and what was not (Safari, Firefox, devices).

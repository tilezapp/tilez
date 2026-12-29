# Tilez – Code structure

Where code goes, for every package and app in the repository. Tilez Cloud's server and its own pages are not public, and not described here. Names such as `dashboard-schema.md` and numbers such as "SV-4" point to the project's own specifications, which are not public either.

## Every package

```
packages/<name>/
  package.json        exports point into src/
  tsconfig.json       includes src and test
  src/
    index.ts          the public API: re-exports what other packages may use
    <role>/…          modules grouped by role, once the package has more than one role
  test/
    <role>/…          one test file per module, mirroring src/ (src/rtsp/sdp.ts → test/rtsp/sdp.test.ts)
    support/          helpers that only tests use (fake hosts, fake peers)
    fixtures/         recorded data and golden vectors the tests read
```

- Tests never live in `src/`. A test imports what it tests through a relative path into `../src/`; a package's own public API is not imported through its package name.
- A package with one role keeps its modules directly in `src/` (`model`, `runtime`, `driver-sdk`, `util`). Once a second role appears, every module goes into a role folder; there are no loose modules next to role folders except `index.ts` and modules the whole package shares (for example `driver-host/src/messages.ts`).
- Test helpers that are part of the public API are code, not tests: `@tilez/driver-sdk/testing` is in `src/`.
- Generic helpers, which know nothing of Tilez (bytes, base64, clocks, number and date formats, XML), belong in `@tilez/util`, not in the package that first needed them. `@tilez/util` has no dependencies and declares the runtime globals it uses, because packages without Node or DOM types (drivers) type-check it too.

## The packages

| Package | `src/` |
|---|---|
| `bridge` | the bridge contract: `types`, `protocol`, `client`, `mock`, `redact`, `conformance` |
| `bridge-node` | the Node host (with an optional address check for every connection) and the conformance peers (`@tilez/bridge-node/conformance`) |
| `display-protocol` | how a display and the hub talk (displays.md DY-30; its README is the description): `messages`, `pictures` (the binary frame), `qoi`. Its test cases are in `cases/`, not `test/fixtures/`: the firmware's tests run them too (DY-31) |
| `driver-sdk` | `driver` (contract), `manifest`, `permission_gate`, `polling_driver`, `readings`, `testing` |
| `driver-host` | `page/` (driver host, host calls, catalog, installed drivers), `worker/` (the Worker runtime), `messages` |
| `drivers` | one module per built-in driver, `config` (their schemas), `manifests` |
| `iridium-ts` | a time-series database on `node:sqlite`, in which the hub keeps its history; it knows nothing of Tilez (its README and `docs/` describe it). It keeps its own style: 2 spaces |
| `layout` | the constraint layout and its expressions; golden vectors in `test/fixtures/` |
| `model` | the dashboard schema (a screen holds tiles and groups of tiles; `tilesOf` gives every tile of a screen): the file in `dashboard.ts`, each tile type's options in `tiles/<type>.ts`, their shared parts in `schema_fields.ts`; parsing, migrations, secret marks; the style defaults and the built-in tile styles as data in `styles/` (read by `style_defaults.ts`; the built-in styles' and templates' files found by `style_files.ts` with `import.meta.glob`, which the servers' rolldown builds get from `importGlobPlugin`; style-templates.md). How to change it: dashboard-schema.md |
| `runtime` | the scheduler and store, the clock check |
| `server-core` | what the Node servers share (casa-server CS-1): `service/` (the core: settings, routes and WebSocket endpoints of the modules with access checks, deny by default, origin; the session cookie, permissions, rate limits, small answers, the version, `GET /api/server`), `pairing/` (with how a hub pairs), `admin/` (a hub's admin password), `dashboards/`, `app/` (serves the app bundle the way the shells do), `cli/` (the command lines' commands, `@tilez/server-core/cli`), `testing/` (a whole service on a free port, `@tilez/server-core/testing`, with a hook for a server's own modules) |
| `tiles` | everything about tiles, React views included: `tiles/` (one folder per tile type with what it shows, its drawing and its view, plus `tile_view` that picks the view and frames it; a group's frame is in `tiles/group/`, and the app places a group's tiles), `elements/` (what tiles are drawn from: gauge, graph, flow, flex label, icon, element layout, colour gradients), `values/` (units, the number a reading gives, on and off of a light or switch, a value's transform), `view/` (what the views share: canvas view, animation loop, tile frame, the tap that sends a command, icons by their legacy or Font Awesome name, with the free set in `icon_sets/`, which the official builds replace with the one in `private/icons`, the tile look, the screen-activity contexts, and the tile environment the app provides) |
| `util` | generic helpers (above), IP addresses and ranges included |
| `video` | `rtsp/` (RTSP, SDP, RTP, the depacketiser that makes pictures of RTP), `hls/` (HLS playlists, fMP4), `codec/` (what is each codec's own, H.264's and H.265's: NAL unit types, parameter sets, codec strings), `webcodecs/` (decoding with WebCodecs: decoder, pipeline), `mse/` (playing through Media Source Extensions where there is no WebCodecs: fMP4 muxer, buffer, pipeline), `stream/` (one camera stream, RTSP or HLS, its Worker and pipeline) |

## The app (`apps/app`)

### Tiles: all in `@tilez/tiles`

Everything about a tile type is in one folder of `@tilez/tiles`, `src/tiles/<type>/`:

- `<type>_tile.ts`: what the tile shows, from its options (`@tilez/model`) and plain values (`valueTileContent`, `thermostatTileContent`, `solarTileContent`, `graphSeries`), and its drawing. No React; unit-tested in Node.
- `<type>_tile_view.tsx`: the React view. It takes the tile's live readings from the **tile environment** (`view/tile_environment.ts`), passes them to the module above and puts the drawing on a canvas. Taps and animation timing are the view's.

The video tile has only a view: it plays `@tilez/video` with the bridge from the environment, an RTSP address of its own or the HLS stream a source gives (video-hls.md).

The app shows tiles with `TileView` and provides the environment (`TileEnvironmentContext`): readings and status from its live data, commands to the sources' drivers, the locale, the bridge. That is all the package knows of the app; without it, tiles show no data.

### Folders

| Folder | What | May import from the app |
|---|---|---|
| `src/main.tsx` | entry: chooses the page by its route (`ui/route.ts`: a path in a browser, after the `#` in a shell): the server's dashboards at `/` (a browser only), the dashboard at `/dash` or `/dash/<name>` with the settings over it (`/settings`, `/settings/<part>`); the engine tests (`/diagnostics`); the Tilez Hub's admin page (`/admin`) | everything |
| `src/screens/` | a browser's root page (`home_page`); the dashboard page: `dashboard_app` (loads the dashboard and the drivers, provides live data and the tile environment, runs the screens), screen deck and screen view (places each `TileView` on the dashboard's grid, fixed or scrolling), side menu, grid | `ui`, `data`, `settings`, `drivers`, `bridge`, `diagnostics` |
| `src/cloud/` | a browser on Tilez Cloud: whether the page came from there (`cloud_server`), and the place where Tilez Cloud's own build puts its pages (`cloud_pages`, `vite/cloud_pages.ts`) | `data`, `ui` |
| `src/settings/` | the settings over the dashboard (`settings_app`, their history in `settings_navigation`, rows in `settings_ui`): Dashboard Store, Dashboards, Security (on a Tilez Cloud), App settings, Diagnostics; the first-start page, the new-dashboard form, the log's settings | `data`, `bridge`, `diagnostics`, `drivers`, `editing`, `secrets`, `ui` |
| `src/editing/` | edit mode: its state as one reducer (`editor_state`: the working copy, the selection, the open dialog; the tile dialog's forms in `tile_forms`), the edit layer over a screen, the working copy's edits, the dialogs (the tile dialog among them), saving | `data`, `screens`, `drivers`, `forms`, `settings` (its rows), `ui` |
| `src/forms/` | forms from `@tilez/driver-sdk`'s form language (dashboard-editor spec §5.6): the form view (sub-forms, lists, alternatives, dependencies) and its rows, each choice, sub-form or list opening a screen of its own; colour and gradient fields with the palette | `settings` (its rows, `settings_ui`), `ui` |
| `src/admin/` | the Tilez Hub's admin page (browsers only): its dashboards, paired devices, a dashboard's JSON in CodeMirror with a preview | `data`, `screens`, `ui`, `bridge` |
| `src/ui/` | the app's own building blocks: the page's route (`route`), the icon glyph, the chrome's colours and Chakra tokens, dialogs with their stack of screens and a boundary that keeps one failing while drawn from taking the app down (`dialog_error_boundary`), asking something that takes time (`asking`), the locale, an element-size hook, the splash screen's end (`splash`) | nothing |
| `src/data/` | the dashboard: its source and cached copy; the stores (`stores`: this device in `device_store`, the Tilez Hub in `casa_server`, a web address); this device's settings (`app_settings`); credentials sealed end-to-end on a Tilez Cloud (`cloud_secrets`); a browser tab's own dashboard at `/dash/<name>` (`tab_dashboard`); its data sources, live data on `@tilez/runtime`, the tile environment built on it | `drivers`, `bridge`, `secrets`, `ui` (the route) |
| `src/device/` | this device's screen asleep (settings spec AP-2 to AP-8): when it is blanked, dimmed or awake (`screen_sleep`), someone near from a sensor's readings (`approach`), the layer, the brightness and the sensor while asleep (`screen_sleep_view`) | `data`, `bridge` |
| `src/drivers/` | the driver Worker entry, the list of drivers (a part of the settings), the driver explorer, the sandbox check; `setup/`, the built-in drivers' setup flows (driver-setup.md): the shared steps there, each driver's flow in a folder of its own (`setup/hue/`, `setup/ha/`, `setup/homey/`) | `bridge`, `forms`, `settings` (its rows), `ui`; `setup/` also `editing` (connection names, the tiles it adds) |
| `src/bridge/` | the bridge transport of each host (the shells' in `transport`, a browser's to the Tilez Hub in `server_transport`), the browser's own wake lock (`page_wake_lock`), the conformance hook | `drivers` (the sandbox check) |
| `src/diagnostics/` | the page's log and its remote sink, the diagnostics page, the frame-time overlay, the app's version (`app_version`), and the probes the report scripts drive (`window.__casaSpike`) | `data`, `bridge`, `secrets` |
| `src/secrets/` | end-to-end credentials (secrets spec SE-11 to SE-14): the space key, the devices' keys, wrapping, the recovery key and the short code to compare (`keys`); this device's keys in IndexedDB (`device_keys`) | nothing |
| `src/reference/` | the reference pages of the dashboard file for people (`docs/reference/dashboards/`), made from the schemas, the tile catalog and the drivers' manifests; written by its test, never imported by the app (dashboard-schema.md) | `editing` (the tile catalog) |
| `src/updates/` | the page's part in the shell's updates of the app (app-updates spec AU-25 to AU-27): saying it started, a downloaded release taking over at a quiet moment, the notice after (`app_updates`) | `bridge`, `diagnostics` |
| `src/assets/` | fonts and other files the page loads | |
| `test/` | mirrors `src/` | |

## The hub (`apps/tilez-hub`)

A Node app (casa-server CS-1, 2026-10-30): the shared core and modules from `@tilez/server-core` (above) with its own. Same rules as a package: `src/` by role, `test/` mirroring it; `test/support/` starts the whole server on a free port (the shared one, with the app's modules).

| Folder | What |
|---|---|
| `src/main.ts`, `src/cli.ts` | entry: puts tilez-hub together from its settings; its command line (pairing, users) |
| `src/bridge/` | the bridge module (one `@tilez/bridge-node` host per WebSocket) and its network policy |
| `src/announce/` | the mDNS announcement |
| `src/logging/` | data logging (data-logging.md): its configuration and the admin page's changes to it, the logger (the runtime with the drivers in worker threads; `driver_worker.ts` is built as `driver-worker.cjs`), the history and its queries, InfluxDB, the module |

A module is a `ServiceModule` (`@tilez/server-core`, `service/http_service.ts`, on Fastify since 2026-10-24): its routes, with their access and body limit, its WebSocket endpoints (on `ws`), a `close`. A new module gets a folder of its own, in `@tilez/server-core` when more than one server has it, else in its app, and is added in the app's `main.ts`; it reads its own settings from the environment. The commands of the command lines are in `@tilez/server-core/cli`, by what they work on.

## The rest

Shells (`apps/electron`, `apps/android`, `apps/ios`) follow their platform's layout. Scripts are in `scripts/`, their tests in `scripts/test/`. The driver template (`templates/driver`) follows the package layout.

## Naming

Files `snake_case`, classes and components `PascalCase`, functions and variables `camelCase`. Names say what a thing is in the product, not which iteration made it: no `poc`, `p4` or step numbers in file, folder, type or function names.

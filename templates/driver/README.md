# Tilez driver template

A driver to start from: `json-http` polls one URL that answers JSON. Copy this folder, change
`driver.json` and `src/driver.ts`, and build.

| File | What it is |
|---|---|
| `driver.json` | The manifest: `id` (what a connection's `driver` names), `name`, `version`, `entry`, the `permissions` the user consents to, the `configSchema` (fields with `"secret": true` hold credentials), and the `sourceSchema` (below) |
| `src/driver.ts` | The driver. Its module's default export creates it. `PollingDriver` from `@tilez/driver-sdk` does the bookkeeping; implement `_configure` and `_refresh` |
| `src/driver.test.ts` | Tests with the SDK's harness (`@tilez/driver-sdk/testing`): recorded answers, and the permission gate with your manifest, so a request to an undeclared host fails here first |
| `build.mjs` | Bundles the driver and the SDK into `dist/driver.js` with esbuild, copies `driver.json`, and prints the SHA-256 the app will show |

## Permissions

A driver runs in a Worker with no network access of its own. It reaches the network only through
`host.fetch`, `host.ws` and `host.tcp`, and only the hosts its manifest allows:

- `configHosts`: configuration fields that name a host (a name, `host:port` or a URL). This is how a
  driver for one device is limited to that device.
- `hosts`: fixed hosts: `api.example.com`, `*.example.com` (subdomains only), `192.168.1.0/24`.
- `ws`, `tcp`: `true` to allow WebSocket or raw TCP connections to those hosts. HTTP is always allowed.

Ports are not limited. Ask for as little as the driver needs: the user sees the list before
installing, and a change of permissions needs their consent again.

## Describing data sources

The dashboard editor sets up a tile's data from what the driver says about it, step by step
(dashboard-editor spec §6):

- `sourceSchema` in `driver.json`: the parameters of a data source, in the order they are chosen,
  each with a `title` and a `description`. Mark with `"x-choices": true` those whose values the
  driver lists; give an `enum` for a fixed set, `const` for a value that is always the same; others
  are typed by the user. `"x-for": "commands"` on a parameter only a tile that sends commands needs,
  and `"x-for": "reading"` on one only a tile that shows a value needs: other tiles do not ask for it.
- `choices(parameter, chosen)`: the values `parameter` can take, given those chosen so far (a
  device, then its attributes), each with a `label`, a `detail` (its current value and unit) and,
  where known, what it `gives`.
- `describeSource(options)`: what a source with these options gives (`number`, `onOff`, `level`,
  `text`, `history`, `record`, with a unit) and the commands it takes, with their arguments.
- `test()`: connect with the configuration and read once; answer `{ ok: true, detail }` or
  `{ ok: false, reason }` in words.

All four are optional. `PollingDriver` answers them from the driver's readings: the fields of the
readings as choices for `attribute` (and the values of a tag for `tagValue`); override `_shape()` to
give units and labels, and `_commands()` for the commands. In the app, Settings, App settings,
Drivers, a connection opens the driver explorer, which asks the driver these questions.

## Build, test and install

```sh
pnpm --filter @tilez/driver-template build     # dist/driver.js and dist/driver.json
pnpm test templates/driver                    # from the repository root
```

In the app, open `#drivers`, choose "Install from a folder…" and pick `dist/`. After the install, a
connection with `"driver": "json-http"` uses it; the dashboard picks it up when it is opened again.
Installed drivers are not available in iOS builds unless the build sets `VITE_CASA_USER_DRIVERS=on`.

Outside this repository, use the SDK as a package: `pnpm --filter @tilez/driver-sdk pack` builds
it with its type declarations into a `.tgz` to install.

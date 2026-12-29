# tilez-hub

The Tilez Hub on a home device (casa-server spec, CS-1 and CS-2): it lets a web browser show a Tilez dashboard. It serves the app to browsers that are paired with it, and it is their bridge to the home network: requests to hubs and APIs, live connections and camera streams go through the server, because a browser cannot open them itself (architecture decision §11). It runs in Docker on a Raspberry Pi or any other machine on the network.

It also **keeps dashboards**: a browser or a Tilez app that is paired with it can load a dashboard from it and save one there, from the dashboard editor. Later versions will add drivers and logs as modules. The bridge can be switched off (`CASA_BRIDGE=off`).

The public server, without a bridge, is Tilez Cloud (tilez-cloud). Until 2026-10-30 tilez-hub and tilez-cloud were one server, `apps/server`, with a profile: [moving a server from there](#moving-from-appsserver).

**On the home network, nothing else is needed** (`CASA_HOME_NETWORK=on`, the default since 2026-11-06): a browser opens `http://<the hub's address>:8080/` and is in, paired without a code while pairing is open, a new hub's way ([Pair a browser](#pair-a-browser)). The log says the addresses. Devices outside the home network are not served directly.

From outside the home, or for HTTPS, it sits behind a **reverse proxy** that provides it with a certificate browsers already trust (Let's Encrypt), such as nginx Proxy Manager, Caddy or Traefik. Browsers then need nothing installed: they open the address and pair.

## Install

The install steps for anyone are in [package-readme.md](package-readme.md), the README of the public repository [activa/tilez-hub](https://github.com/activa/tilez-hub), which the package page shows: change both together.

The hub is published as an image, `ghcr.io/activa/tilez-hub`, for 64-bit ARM (a Raspberry Pi 4 or 5 with a 64-bit system) and x86-64. Docker or Podman is all a machine needs; it is meant for Linux (a Raspberry Pi, a NAS, a home server).

**With Docker:**

```sh
docker run -d --name tilez-hub --network host --restart unless-stopped \
  -v tilez-hub-data:/data ghcr.io/activa/tilez-hub:latest
docker logs tilez-hub
```

**With Podman,** the same with `podman` for `docker`. A container started this way comes back after a reboot only with Podman's restart service on: `systemctl enable podman-restart` (as root), or, rootless, `systemctl --user enable podman-restart` and `loginctl enable-linger`.

The log shows the addresses a browser on the home network opens (`http://192.168.1.10:8080/`, say): open one, and the browser is paired, without a code while pairing is open ([Pair a browser](#pair-a-browser)). Then set an [admin password](#the-admin-password) on its admin page.

- **The network:** `--network host` lets the hub reach the devices on your network as the machine does, and announce itself so that the apps find it. On Docker Desktop (Windows, macOS), turn on host networking first (Settings → Resources → Network); not tried there.
- **Its data** (paired devices, dashboards) is in the volume `tilez-hub-data`. Keep it when updating.
- **Settings** go in `-e NAME=value` options, or in a file of `NAME=value` lines given with `--env-file <file>`: the table under [Settings](#settings). For example `-e CASA_PORT=8090` when another program uses port 8080.
- **The command line:** `docker exec -it tilez-hub node cli.cjs <command>` ([Command line](#command-line)), such as `pair` for a pairing code.
- **The version:** `latest` is the newest. A version can be pinned instead: `ghcr.io/activa/tilez-hub:1.0.1` (the newest of 1.0.1) or a full one (`1.0.1.11071`).

**To update:** on the hub's admin page, under **Settings**. The hub finds an update on Tilez Cloud by itself, says what changed, and installs it when you choose **Update**. A new image is needed only now and then, when the admin page says so:

```sh
docker pull ghcr.io/activa/tilez-hub:latest
docker rm -f tilez-hub
docker run -d --name tilez-hub ...      # the same command as above, with your settings
```

**With Docker Compose** (or `podman compose`), a `compose.yaml` in a folder of its own:

```yaml
services:
  tilez-hub:
    image: ghcr.io/activa/tilez-hub:latest
    network_mode: host
    restart: unless-stopped
    volumes:
      - tilez-hub-data:/data
    # Settings (README, "Settings"), for example:
    # environment:
    #   CASA_PUBLIC_URL: https://casa.example.com/

volumes:
  tilez-hub-data:
```

Then `docker compose up -d`, and `docker compose pull && docker compose up -d` to update. The command line: `docker compose exec tilez-hub node cli.cjs <command>`. Compose names the volume after the folder (`<folder>_tilez-hub-data`).

## Start it from a checkout

For development, or a machine that builds the hub itself (a Raspberry Pi, for example): with this repository checked out, on the machine that will run it:

```sh
cp apps/tilez-hub/casa.env.example apps/tilez-hub/casa.env     # settings for this machine, see below
docker compose -f apps/tilez-hub/compose.yaml up -d --build
docker compose -f apps/tilez-hub/compose.yaml logs casa
```

The server listens on port 8080 (`CASA_PORT`). The log shows the addresses a browser on the home network opens (`http://192.168.1.10:8080/`, say).

After a `git pull`: `docker compose -f apps/tilez-hub/compose.yaml up -d --build`. Your `casa.env` is not in git, so a pull never touches it.

## Moving from apps/casa-node

Until 2026-11-04 this was casa-node, in `apps/casa-node`; with the app's new name, Tilez, it is tilez-hub. The data stays where it is: the volume keeps its name, `casa-node_casa-data`. On a machine that ran it, once, **in this order**:

1. **Stop the old container** while its compose file is still there, before the pull: `docker compose -f apps/casa-node/compose.yaml down`. (After the pull: `docker compose -p casa-node down`.) It holds port 8080 on the host network, and compose now names the project `tilez-hub`, after the folder, so it would not stop the old one by itself.
2. `git pull`.
3. **Move the settings:** `mv apps/casa-node/casa.env apps/tilez-hub/casa.env`. Git leaves `apps/casa-node` behind with that file in it (and a `dist` or `node_modules`, where it was built there): remove the folder then. Without this step the server starts with its defaults, and the address it announces stops working. A `CASA_PROFILE=casa-node` in it is still taken.
4. **Start it:** `docker compose -f apps/tilez-hub/compose.yaml up -d --build`, then `logs casa`: it says `service: tilez-hub`, and no warning about the volume. Check that the admin page lists your dashboards and paired devices, and that a paired tablet still shows its dashboard.
5. **Remove the old image** when it runs: `docker image rm casa-node`.

The settings keep their names (`CASA_…`, in `casa.env`), and so does the service in the compose file (`casa`).

## Moving from apps/server

Until 2026-10-30 this was `apps/server`, started with `apps/server/compose.yaml`. On a machine that ran it, once:

1. **Stop the old container** while its compose file is still there, before the pull: `docker compose -f apps/server/compose.yaml down`. (After the pull: `docker compose -p server down`.) It holds port 8080 on the host network.
2. `git pull`.
3. **Move the settings:** `mv apps/server/casa.env apps/tilez-hub/casa.env` (git leaves the old folder with only that file in it; remove it then). Take out `CASA_PROFILE`: the server stops at `public-server` and only warns about `local-admin`.
4. **The data** is in the volume compose made for the old file, `server_casa-data`. Since 2026-11-04 tilez-hub has a volume of its own: move the data as the next section says, instead of starting it here.

## Moving the data to tilez-hub's own volume

Until 2026-11-04 the compose file used the volume of `apps/server`, `server_casa-data`, and compose warned on every start: `volume "server_casa-data" already exists but was created for project "server" (expected "tilez-hub")`. Now it uses `casa-node_casa-data`. On a machine that ran it before, once, **in this order** (started before the copy, tilez-hub would begin with an empty volume; the old one is untouched until the last step):

1. `git pull`.
2. **Stop it:** `docker compose -f apps/tilez-hub/compose.yaml down`.
3. **Make the new volume**, without starting: `docker compose -f apps/tilez-hub/compose.yaml up --no-start --build`.
4. **Copy the data**: `docker run --rm -v server_casa-data:/from:ro -v casa-node_casa-data:/to alpine sh -c 'cp -a /from/. /to/'`.
5. **Start it:** `docker compose -f apps/tilez-hub/compose.yaml up -d`, then `logs casa`: no warning about the volume. Check that the admin page lists your dashboards and paired devices, and that a paired tablet still shows its dashboard.
6. **Then remove the old volume:** `docker volume rm server_casa-data`.

A new install needs none of this: compose makes `casa-node_casa-data` itself.

## The reverse proxy: nginx Proxy Manager

1. **A name for the server**, for example `casa.example.com`, under a domain you control.
   - For Let's Encrypt's check, the name must point to your public address, with port 80 forwarded to nginx Proxy Manager.
   - So that browsers at home go to the proxy directly, add a local DNS record in your router that points the name to the proxy's LAN address.
2. **A proxy host** in nginx Proxy Manager:
   - **Details:** domain name `casa.example.com`; scheme `http`; forward hostname or IP: the address of the machine running the Tilez Hub (its LAN address; not `localhost` when nginx Proxy Manager runs in Docker); forward port `8080`; **Websockets Support on**; Block Common Exploits on.
   - **SSL:** request a new Let's Encrypt certificate; Force SSL and HTTP/2 on.
   - **Access list** (recommended for now): one that allows only your LAN, for example `192.168.1.0/24`. Without it the server is reachable from the internet; only paired browsers get in, but read [What a paired browser can see](#what-a-paired-browser-can-see) first.
3. **Where the proxy connects from.** The server answers only its reverse proxy. A proxy on the same machine is known (it connects from the machine itself or a Docker network). For a proxy on another machine, set its address in `casa.env`: `CASA_PROXY_ADDRESSES=192.168.1.5`.

Caddy and Traefik work the same way: forward `https://casa.example.com` to `http://<machine>:8080`, with WebSockets and the usual `X-Forwarded-For` and `X-Forwarded-Proto` headers, and the `Host` the browser asked for.

## Pair a browser

**How devices join is set on the admin page** (`https://casa.example.com/admin`, **Settings**, "How a new phone, tablet or computer gets in"; hub-pairing spec HP-6 to HP-9, hub-usability HB-28), or with the [command line](#command-line) (`pairing`). Not with a setting any more: `CASA_PAIRING` does nothing since 2026-11-13.

- **By itself** (a new hub's; `open` on the command line): a browser is paired the first time it opens the hub, and a Tilez app without a code. Then everyone who reaches the hub gets in, and can use its bridge into your network: behind a reverse proxy that is reachable from the internet, give it an access list that allows only your LAN, or a login.
- **With this hub's PIN** (`pin`): one PIN of 6 digits, which you set or have made, and pass on. A device types it where a code goes. Wrong PINs are limited: 10 per address and 30 in all per hour.
- **With a one-time code each** (`code`): a code from the admin page (**Browsers and apps**, **Add a browser or app**) or the command line (`pair`) works once, for ten minutes.

A temporary code works in every mode, for a visitor who should not learn the PIN.

With a PIN or a code:

1. Open `https://casa.example.com/`. A browser that is not paired gets only the pairing page.
2. Type the PIN or the code, and a name for the browser.
3. The browser shows Tilez's first-start page: choose where its dashboard comes from, as on any device.

Each browser shows **its own dashboard**, which it loads from the hub when it opens: it keeps only which one, not a copy of it, nor its passwords (hub-usability HB-8).

**The Tilez app** (Windows, macOS, Android, iOS) pairs the same way: in the app's settings, **Dashboard storage**, **A Tilez Hub**: the hubs on the home network are listed, or **Type its address instead** (`https://casa.example.com/`); then the PIN or a code, and **Join**. The app keeps its token on the device. It is listed and removed like a browser, on the admin page's **Browsers and apps**, which shows whether each browser and app is online now and which of the hub's dashboards it shows (hub-usability HB-18: a browser's pages say so over their bridge connections, an app every minute while it is in front, with `PUT /api/presence`).

## Updates

The image starts a launcher (`launcher.cjs`), which runs the hub's server: the image's own, or a newer one from Tilez Cloud (docs/specs/hub-updates.md). The server and the app it serves are JavaScript, so most updates need no new image:

- **Finding them:** the hub looks on Tilez Cloud a minute after it starts and every 6 hours, or on **Check now**, on the admin page's **Settings**, and downloads what it finds into its data folder. Only releases signed with Tilez's key are taken, and every file is checked against its hash before it runs.
- **Installing:** **Update** on the admin page. The hub starts again with the new version (open pages load again by themselves); one that does not start within a minute is given up, and the one before it runs again.
- **The channel:** Stable, or Test for earlier releases.
- **A new image** is needed when a release needs a newer Node or launcher: the admin page says so. **Go back to** the image's version, on the admin page, runs the image's own again.
- `CASA_UPDATES=off` stops it: the hub is then updated with a new image only.

## Data logging

The hub keeps a history of your home's numbers (docs/specs/data-logging.md): it reads them itself, with the same drivers as the apps, whether or not a device shows them.

- **What it logs:** only the values chosen for it: in a tile's dialog (**Log on the hub**), in a guided setup's **What to show**, or on the admin page's **Data logging**. Saving a dashboard adds nothing by itself. A system the hub reads already is read once for all its values.
- **Where:** `history.db` in the data folder: every value for 30 days, then hourly averages for 2 years. A value is kept when it changes, and at least every 5 minutes. Values are written once a minute, all under the metric `tilez`, each known by its tags: its connection and its source's options (`connection=Hubitat`, `device=7`, `attribute=temperature`).
- **InfluxDB:** every value is written to each InfluxDB (1 or 2) set up on the admin page too, as the history keeps it: `tilez,attribute=temperature,connection=Hubitat,device=7 value=21.5`. The hub reaches it directly (also on its own machine). While it cannot be reached, up to a day of values waits.
- **In dashboards:** devices paired with the hub read the history (`GET /api/hub/history/values`, `GET /api/hub/history?value=<signature>&period=24h&grouping=15m&func=mean`): a value tile's sparkline **From the hub**, and the **Tilez Hub history** connection, for graphs and values.
- **Setting it up:** the admin page's **Data logging** lists each value with its last reading, or why it fails (**On a dashboard** marks one a dashboard's tile shows), and sets it all up: connections (taken from a dashboard, or new), their values with check marks, each value's name, unit and transform, turning values off, and how long values are kept. It is kept in `logging.json`. `CASA_LOGGING=off` turns logging off.
- **A dashboard's connection:** one taken from a dashboard (with **Log on the hub**, or on **Data logging**) follows it (docs/specs/hub-usability.md HB-19): each time the dashboard is saved, logging takes its settings again, so a renewed token or password reaches it. When the dashboard is deleted, or saved without that connection, logging keeps what it had and goes on with it, as its own (HB-22); changing its settings on **Data logging** makes it logging's own too. One of logging's own can follow a dashboard's connection of its kind again: **Use a dashboard's connection**, in its ⋯ menu (HB-22). At its start, the hub takes in what changed while it was down: a dashboard renamed, deleted or put back from a backup.

## The admin password

The hub has **one admin password**, and no users (hub-pairing spec HP-1 to HP-5). It is not required, but until it is set every section of the admin page asks for one, and every paired browser can open that page.

- **What it protects:** the admin page, with the devices, how they pair, and the password itself. Paired devices still show, edit and manage their dashboards without it, as the Tilez apps do.
- **Set it** on the admin page, under **Settings** (or **Set one** on **Overview**), or with the command line: `admin-password`. Changing or removing it on the admin page asks for the current one.
- **Signing in:** a browser signs in at `https://casa.example.com/signin`, which also pairs it, and stays signed in for 30 days after it was last used. "Sign out" at the bottom of the admin page's menu ends that, not the pairing.
- **Forgotten:** `admin-password` on the command line sets a new one; `admin-password remove` removes it.

Until 2026-11-13 the hub could have users (`CASA_USERS=on`). That setting does nothing now; devices that signed in with a user stay paired.

## Settings

Installed from the image: `-e` or `--env-file` with `docker run`, or `environment:` in the compose file ([Install](#install)). From a checkout: in `apps/tilez-hub/casa.env` (start from `casa.env.example`), then `docker compose -f apps/tilez-hub/compose.yaml up -d`; Docker Compose 2.24 or later reads that file only when it exists.

| Variable | Default | What |
|---|---|---|
| `CASA_PORT` | `8080` | The port the reverse proxy forwards to |
| `CASA_PROXY_ADDRESSES` | `127.0.0.0/8,::1,172.16.0.0/12` | Addresses or ranges the reverse proxy connects from (a request from there that says whose it is, `X-Forwarded-For`, is taken as the proxy's). The default covers a proxy on the same machine, natively or in Docker. `off`: [this machine only](#without-a-reverse-proxy) |
| `CASA_HOME_NETWORK` | `on` | `on`: devices on the home network (private addresses) are also served directly, over plain http, at `http://<the hub's address>:8080/`; `off`: only through the proxy. Either way a reverse proxy on another machine must be in `CASA_PROXY_ADDRESSES`: one that is not (its requests say whose they are, `X-Forwarded-For`) is refused, and the log says so |
| `CASA_LISTEN` | all addresses; `127.0.0.1` without a proxy | The address to listen on |
| `CASA_DATA` | `/data` in Docker, `./data` otherwise | Everything the server keeps (below) |
| `CASA_BRIDGE` | `on` | `off` switches the bridge module off |
| `CASA_NET_ALLOW` | | Addresses or ranges the bridge may reach although the defaults refuse them (`127.0.0.1` for a hub on the same machine). They win over every refusal |
| `CASA_NET_DENY` | | More addresses or ranges the bridge may not reach (`0.0.0.0/0,::/0` together with `CASA_NET_ALLOW` allows only what is listed) |
| `CASA_PUBLIC_URL` | | The address the apps use, at your reverse proxy (`https://casa.example.com/`, or `http://hub.lan/` for a proxy on the LAN without TLS: then the browsers' session cookie is not Secure, and anyone on the LAN who can watch the traffic can read it). The server announces it on the LAN, so that "Add a Tilez Hub" in the apps lists it. Behind a proxy, without it, the server does not announce itself |
| `CASA_NAME` | the machine's name | The name the apps list |
| `CASA_MDNS` | `on` | `off`: the server does not announce itself on the LAN (mDNS, `_casa._tcp`) |
| `CASA_UPDATES` | `on` | `off`: the hub does not look for updates on Tilez Cloud; it is updated with a new image only |
| `CASA_LOGGING` | `on` | `off`: the hub logs nothing, and reads no devices of its own (data logging, on the admin page's **Data logging**) |
| `CASA_CHROMIUM` | the usual places of Chromium, Chrome or Edge | The browser that runs a page for each display, two at most (displays DY-20, DY-23); without one, a display joins but is shown nothing. Started for the first display, stopped ten minutes after the last |
| `CASA_CHROMIUM_SANDBOX` | `auto` | `auto` uses Chromium's sandbox where the machine gives it one, and does without it elsewhere, which the log says. With Docker's own settings there is none: a seccomp profile that allows `clone`, `unshare`, `setns` and `chroot` gives it one. `on` needs it (without one, a display is shown nothing); `off` never uses it |
| `CASA_CLOUD_URL` | `https://cloud.tilezapp.com` | Where the hub looks for updates |
| `CASA_SECRETS` | `file` | `store`: dashboards' credentials are kept apart from the dashboard files, encrypted with the server's key ([below](#credentials-kept-apart)) |
| `CASA_SECRET_KEY_FILE` | | With `store`: the server's key, made there at the first start. Outside the data folder |

The bridge reaches the LAN and the internet, but by default not the server's own machine (loopback), link-local addresses (including cloud metadata at 169.254.169.254), multicast and broadcast. It checks the address a name resolves to, and every redirect.

Names the dashboard uses (a hub, InfluxDB) must resolve on the server's machine. A single-word name such as `nas` may not; use the full name (`nas.lan`).

## Command line

On the server (installed from the image: `docker exec -it tilez-hub node cli.cjs …`; from a checkout: `docker compose -f apps/tilez-hub/compose.yaml exec casa node cli.cjs …`):

| Command | What |
|---|---|
| `pair` | A new pairing code, in every mode |
| `clients` | The paired browsers and apps |
| `revoke <id>` | Unpairs a browser and deletes its data; its open pages are disconnected within seconds |
| `pairing` | How devices pair now, and the PIN |
| `pairing open\|code\|pin [<6 digits>]` | Sets how devices pair; `pin` without digits makes a new PIN |
| `admin-password` | Sets the admin password, also when it is forgotten; asked twice (or read from the input's first line). Browsers signed in with the old one sign in again |
| `admin-password remove` | Removes it: every paired browser can open the admin page |
| `secrets migrate` | With `CASA_SECRET_KEY_FILE` set: every dashboard's credentials into the store now, rather than at its next save |
| `secrets export` | With `CASA_SECRET_KEY_FILE` set: the credentials back into the dashboard files, the store emptied; then run with `CASA_SECRETS=file` |

## What a paired browser can see

**A dashboard holds credentials** (hub tokens, camera passwords; decision §12), and a browser that shows it receives them. Pair only browsers of people who may have them, and revoke a browser you no longer use or that is lost. A paired browser can also reach, through the server, whatever on the network the server's settings allow.

**Every paired browser and app can read every dashboard the server keeps**, with the credentials in it, and change, delete and duplicate them. A hub has no roles since 2026-11-13: a reader made before is like every other device. The admin page, with the devices and how they pair, is for whoever knows the [admin password](#the-admin-password), once it is set.

The server's data folder holds the pairing tokens (as hashes), the dashboards it keeps (in `dashboards/`) and each browser's own copy, with their credentials; keep backups of it as private as the dashboards themselves.

## Credentials kept apart

By default a dashboard file holds its credentials (hub tokens, passwords), and you can edit it by hand (docs/specs/secrets.md SE-5). With `CASA_SECRETS=store` the server keeps them apart, encrypted with its own key (SE-6):

- **The files:** a dashboard file holds a placeholder instead, such as `"token": "${secret:hub.token}"`; the values are in `secrets/` in the data folder.
- **Devices and browsers** get the dashboard with the values, as before.
- **A value you type into a file** is used, and moved into the store at the next save.
- **The key** is in `CASA_SECRET_KEY_FILE`, made at the first start. Keep it outside the data folder (in Docker, a volume or a file of its own), and keep a copy: **without it, the credentials kept apart are lost**, and a copy of the data folder alone does not give them.
- **What it knows:** the built-in drivers' credential fields. An installed driver's stay in the file, for now.
- **Switching:** `cli.cjs secrets migrate` moves the credentials now; `secrets export` writes them back into the files before you switch back to `CASA_SECRETS=file`.

## Data folder

| Path | What |
|---|---|
| `pairing/` | Paired browsers and unused codes, as hashes; how devices pair, with the PIN (`settings.json`) |
| `admin/` | The admin password, as a scrypt hash, and the browsers signed in with it |
| `updates/` | The updates from Tilez Cloud: the one that runs, the one before it, one that is ready, and which went wrong (docs/specs/hub-updates.md) |
| `users/` | Users from before 2026-11-13, no longer used: it can be deleted |
| `clients/<id>/storage/` | One paired browser's storage: which of the hub's dashboards it shows, and each tab (no copy of them since 2026-12-16; the hub removes those kept before when it starts), its own dashboards, its installed drivers |
| `dashboards/` | The dashboards, a file each (`<name>.json`), and beside it its id (`<name>.id`), kept through renames: browsers and apps follow a dashboard by its id (hub-usability HB-5). Copy them together: a dashboard without its id gets a new one, which they find by its name |
| `secrets/` | With `CASA_SECRETS=store`: each dashboard's credentials, and data logging's (`.logging`), encrypted with the server's key |
| `logging.json` | What the hub logs: its connections, the dashboard connection each follows (by the dashboard's id) or since when it is logging's own, and their values ([Data logging](#data-logging)) |
| `history.db` | The logged values (SQLite, with `history.db-wal` beside it while the hub runs) |
| `logging/` | The storage of the drivers the hub runs to log |

## Without a reverse proxy

**On the home network** this is the default: see the top of this page. What follows is for tests and checks on the server's own machine.

Only on the server's own machine, for tests and checks in a browser there: `CASA_PROXY_ADDRESSES=off` serves plain HTTP at `http://localhost:8080/` (browsers treat `localhost` as secure), listening on `127.0.0.1` only; it refuses any other `CASA_LISTEN`.

The server has **no HTTPS of its own** any more (removed 2026-10-24). It refuses to start with the settings that made it serve HTTPS (`CASA_TLS=own`, `CASA_TLS_CERT`, `CASA_TLS_KEY`), rather than serve plain HTTP where HTTPS was expected: put a reverse proxy in front, and remove them. `CASA_CERTIFICATE_PORT` and `CASA_HOSTNAMES` did nothing behind a proxy; the log says to remove them. A data folder from then still has `tls/`, with the old authority's private key; the server says so in its log, and it can be deleted.

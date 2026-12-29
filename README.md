# Tilez

**Your home on every screen.**

Tilez is a free dashboard app for your home. It connects directly to the hubs and devices you already have, including Home Assistant, Homey, Hubitat and Philips Hue, and shows them as tiles you can tap: lights, heating, energy, solar, weather, energy prices and cameras. It runs on Android, iOS, Windows and macOS, and in any browser through Tilez Hub, a small server you run at home. No ads, no tracking, no subscription.

![A Tilez dashboard on a wall tablet, showing the demo home](.github/images/dashboard.jpg)

**To use Tilez,** go to [tilezapp.com](https://tilezapp.com): how to get it, and the guide. You need nothing from this page for that. The app has a demo home, so you can try it without any devices.

**This page** is for those who want to read the code, build Tilez themselves, or add to it.

## What is here

| Folder | What |
|---|---|
| `apps/app` | The app itself: one React app, which every platform shows |
| `apps/electron`, `apps/android`, `apps/ios` | The shells around it for Windows and macOS, Android, and iOS |
| `apps/tilez-hub` | [Tilez Hub](apps/tilez-hub/README.md): serves Tilez to browsers at home, and keeps dashboards |
| `packages/drivers` | The built-in drivers: Home Assistant, Hue, MQTT and the others |
| `packages/driver-sdk`, `templates/driver` | What you need to [write a driver](templates/driver/README.md) of your own |
| `packages/*` | The rest: the tiles, the dashboard's file format, layout, video, the bridge to the device |
| `docs/reference` | [Everything a dashboard file can hold](docs/reference/dashboards/dashboard-file.md) |

[docs/code-structure.md](docs/code-structure.md) says where things go, package by package.

Not here: the server of Tilez Cloud, which is optional. Tilez works without it, except for what comes from it, such as the Tilez weather, the Tilez energy prices and dashboards kept in Tilez Cloud.

You will meet the name **Casa** in the code, in settings such as `CASA_PORT`, for example. It is the project's working name.

## Build it

You need Node 26 or later and pnpm (`npm install --global corepack`, then `corepack enable`).

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm dev:web          # the app in a browser, at http://localhost:5173
pnpm start:electron   # the desktop app, built and started
```

A browser may not reach most devices by itself, so with `dev:web` alone, use the demo home. To work with real devices, use the desktop app or Tilez Hub.

**Tilez Hub:**

```sh
pnpm build:web && pnpm --filter @tilez/tilez-hub build
node apps/tilez-hub/dist/main.cjs
# or its image:
docker build -f apps/tilez-hub/Dockerfile -t tilez-hub .
```

Then open http://localhost:8080. Started with `node`, the hub keeps its dashboards and settings in a folder `data` here, which git ignores.

**Android** (Android Studio, or JDK 17 or later and the Android SDK, version 36, with `ANDROID_HOME` set to its folder) and **iOS** (a Mac with Xcode 16 or later, and `brew install xcodegen`):

```sh
pnpm build:web && pnpm sync:web                      # copies the app into both shells
cd apps/android && ./gradlew assembleDebug
cd apps/ios && xcodegen generate && open Casa.xcodeproj
```

**The icons look different.** The official builds use Font Awesome Pro, whose license does not allow it in a public repository. A build from this code uses Font Awesome Free: most icons are there, some are replaced by one that looks like it.

**Your build stays yours.** The official apps and Tilez Hub update themselves from Tilez Cloud. A build from this code has a build number above any official one, so that an official update never replaces it. It still asks Tilez Cloud what the newest release is; for Tilez Hub, `CASA_UPDATES=off` stops that too.

## Your own version

The code is under the [Apache License 2.0](LICENSE): you may use it, change it and share it, also commercially. Two things are not part of that:

- **The name and the logo.** They belong to ARVADA BV: [BRANDING.md](BRANDING.md) lists the logo's files, and says what you may do with them. A version you publish needs its own name, its own logo and its own app ID. It should not send its users to Tilez Cloud as if it were the official app.
- **The official builds.** The apps in Google Play and the App Store, the desktop installers, the app's updates and the Tilez Hub image are built and published only by ARVADA BV.

What Tilez uses from others is in [NOTICE](NOTICE) and [THIRD_PARTY.md](THIRD_PARTY.md).

## Take part

- **Something is wrong, or you have an idea:** open an [issue](https://github.com/tilezapp/tilez/issues).
- **A change to the code:** read [CONTRIBUTING.md](CONTRIBUTING.md) first. Pull requests come in here in an unusual way, with your name kept.
- **A security problem:** never in an issue. [SECURITY.md](SECURITY.md) says how.
- **Your device isn't supported?** [Write a driver](templates/driver/README.md). It is a small JavaScript module that runs in a sandbox and reaches only what its user allows.

## How it is made

Tilez started as a personal project. Most of its code since was written with AI (Claude), to the maintainer's requirements and specifications, and every change is reviewed and tested before it ships.

The tests are beside the code, in each package's `test` folder. Every change runs them, and [CI](.github/workflows/ci.yml) builds the shells as well. One suite checks that each platform gives the app the same things, in the same way.

## Who makes Tilez

Tilez is made by ARVADA BV, an electrical and home automation company in Belgium, and maintained by Philippe Leybaert ([@activa](https://github.com/activa)). It is free for everyone, whether or not they are ARVADA's customers.

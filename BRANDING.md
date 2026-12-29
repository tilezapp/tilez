# The name and the logo

The code of Tilez is under the [Apache License 2.0](LICENSE). **The name Tilez and its logo are not.** They belong to ARVADA BV, all rights reserved, so that everyone can tell the official Tilez from other versions of it.

## The logo's files

The logo is a square of four green quadrants, with a house in the space between them. These files hold it, and are not under the Apache License:

- [`apps/app/public/app-icon-new.svg`](apps/app/public/app-icon-new.svg), the logo itself
- [`apps/app/public/app-icon.svg`](apps/app/public/app-icon.svg)
- [`apps/app/public/app-icon-180.png`](apps/app/public/app-icon-180.png)
- [`apps/app/public/app-icon-512.png`](apps/app/public/app-icon-512.png)
- [`apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml`](apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml)
- [`apps/electron/build/icon-mac.png`](apps/electron/build/icon-mac.png)
- [`apps/ios/Casa/Assets.xcassets/AppIcon.appiconset/app-icon-1024.png`](apps/ios/Casa/Assets.xcassets/AppIcon.appiconset/app-icon-1024.png)
- [`apps/ios/Casa/Assets.xcassets/Splash.imageset/splash@2x.png`](apps/ios/Casa/Assets.xcassets/Splash.imageset/splash@2x.png) and [`splash@3x.png`](apps/ios/Casa/Assets.xcassets/Splash.imageset/splash@3x.png)

The same goes for any other form of the logo, such as an icon made from these files.

## What you may do

- **Build Tilez for yourself,** changed or not, with the name and the logo in it.
- **Keep them in a copy of this repository** that you use to work on Tilez, such as a fork for a pull request.
- **Say what is true:** that something works with Tilez, is made for it or is based on it, and write about Tilez with its name and its logo.

## What you may not do

- **Publish an app, an image or a service of your own** under the name Tilez or a name that looks like it, or with the logo or one that looks like it.
- **Suggest that ARVADA BV made, checked or supports** what you publish.

## Before you publish your own version

1. Give it a name of its own.
2. Replace the files above with your own. `scripts/make-app-icons.mjs` makes them all from `app-icon-new.svg`, but is written for this logo, and puts the word Tilez on the splash: change it, or make the files yourself.
3. Give it an app ID of its own, in [`apps/app_ids.xcconfig`](apps/app_ids.xcconfig).

Not sure whether something is fine? [Ask in an issue](https://github.com/tilezapp/tilez/issues).

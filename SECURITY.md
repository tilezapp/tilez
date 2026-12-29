# Security

## Report a problem

**Please don't open an issue for a security problem.** Use [Report a vulnerability](https://github.com/tilezapp/tilez/security/advisories/new) instead: only you and the maintainer see it.

Say what you found, how to reproduce it, and in which version (it is at the bottom of the app's settings). Leave out real passwords, tokens and addresses.

You get an answer there. Please keep the problem to yourself until a version without it is out. If you like, you are named when it is made public.

## What counts

- The apps, Tilez Hub and the drivers in this repository.
- Tilez Cloud, too, although its code is not here. Please test with an account of your own, and not in a way that hinders others.

## Which versions

Only the newest version of each app and of Tilez Hub gets fixes.

## Good to know

- **A dashboard file can hold passwords and tokens** of your devices. A browser or an app that may show a dashboard gets them. That is how Tilez works, and is described in [Tilez Hub's README](apps/tilez-hub/README.md#what-a-paired-browser-can-see).
- **The code holds some keys on purpose.** The conformance suite has a certificate with its key, which nothing trusts. The Uconnect driver has the keys of the car makers' own apps, which are the same for everyone.

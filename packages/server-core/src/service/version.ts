// The server's version: the app's (apps/app/package.json) with the commit built, `0.1.0+4955ef3`, as
// the app shows its own (docs/specs/settings.md DI-3); the server is built and deployed with the app
// it serves. Set by the bundle (rolldown.config.mjs); `dev` when run from source (tests).

declare const __CASA_VERSION__: string | undefined;

export const serverVersion: string = typeof __CASA_VERSION__ === 'string' ? __CASA_VERSION__ : 'dev';

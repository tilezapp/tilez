/**
 * The bridge level (docs/specs/app-updates.md AU-5, AU-6): what a page may rely on in the shell.
 * Each shell says the level it has (`HostInfo.bridgeLevel`); a downloaded bundle runs only on a
 * shell at the level it was built with or higher. Raise it with every change the page relies on in
 * the shell: an operation or a field added, changed or removed, a `casaHost` field, what the scheme
 * handlers serve, a native permission a feature needs. The shells have it as a constant of their
 * own (`BridgeHost.level` in Swift, `BRIDGE_LEVEL` in Kotlin), which test/level.test.ts compares.
 */
export const BRIDGE_LEVEL = 1;

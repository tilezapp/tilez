import type { Connection } from '@tilez/model';

// Add a tile's "From your systems" (editor-usability.md EU-29): the dashboard's connections whose
// driver has a setup flow (Hue, Home Assistant, Homey, ESPHome; driver-setup.md DS-1), each opening
// that flow's "What to show" for the screen being edited.

/** What `systemsOf` reads of a resolved driver (`DriverCatalog.resolve`). */
export type ResolvedForSystems = { readonly ok: true; readonly builtIn: boolean; readonly manifest: { readonly name: string } } | { readonly ok: false };

/** A connection to make tiles from: its name, and its driver's name in words. */
export interface SystemRow {
    readonly name: string;
    readonly driverName: string;
}

/**
 * The connections, in the dashboard's order, whose driver resolves and `hasFlow` (built-in drivers
 * only: an installed driver keeps the form, DS-1). One whose driver does not load is left out.
 */
export function systemsOf(
    connections: Readonly<Record<string, Connection>>,
    resolve: (driver: string) => ResolvedForSystems,
    hasFlow: (driver: string, builtIn: boolean) => boolean,
) : SystemRow[] {
    const rows: SystemRow[] = [];

    for (const [name, connection] of Object.entries(connections)) {
        const resolved = resolve(connection.driver);

        if (resolved.ok && hasFlow(connection.driver, resolved.builtIn)) {
            rows.push({ name, driverName: resolved.manifest.name });
        }
    }

    return rows;
}

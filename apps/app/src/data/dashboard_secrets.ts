import type { DriverCatalog } from '@tilez/driver-host';
import { manifestSecretKeys } from '@tilez/driver-sdk';
import { placeholderName, type Dashboard } from '@tilez/model';

/** The credential fields of each driver, the installed ones' included, from their manifests (secrets SE-3). */
export function secretKeysOfDrivers(drivers: DriverCatalog) : (driver: string) => readonly string[] {
    return (driver) => {
        const resolved = drivers.resolve(driver);

        return resolved.ok ? manifestSecretKeys(resolved.manifest) : [];
    };
}

/**
 * The credentials in a dashboard, as values to mask in the log (decision §12): each connection's
 * config fields that its driver's manifest marks secret. A camera's address is none since
 * 2026-11-20 (the owner: it is not a password).
 */
export function dashboardSecrets(dashboard: Dashboard, drivers: DriverCatalog) : string[] {
    const secrets: string[] = [];
    for (const connection of Object.values(dashboard.connections)) {
        const driver = drivers.resolve(connection.driver);
        if (!driver.ok) {
            continue;
        }
        for (const key of manifestSecretKeys(driver.manifest)) {
            const value = connection.config[key];
            // A placeholder (secrets SE-1) is no credential: nothing to mask.
            if (typeof value === 'string' && value !== '' && placeholderName(value) === undefined) {
                secrets.push(value);
            }
        }
    }

    return secrets;
}

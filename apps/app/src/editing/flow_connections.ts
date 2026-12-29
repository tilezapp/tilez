import type { DriverCatalog } from '@tilez/driver-host';
import { readForm, startsFlows } from '@tilez/driver-sdk';
import type { Dashboard } from '@tilez/model';

/** The names of the dashboard's connections whose system has flows for a tap to start (tiles spec TA-10). */
export function flowConnections(dashboard: Pick<Dashboard, 'connections'>, catalog: Pick<DriverCatalog, 'resolve'> | undefined) : string[] {
    return Object.entries(dashboard.connections).flatMap(([name, connection]) => {
        const driver = catalog?.resolve(connection.driver);

        return driver?.ok && startsFlows(readForm(driver.manifest.sourceSchema)) ? [name] : [];
    });
}

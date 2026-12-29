import { runDriverWorker } from '@tilez/driver-host/worker';
import { createBuiltInDriver } from '@tilez/drivers';

// The driver Worker's entry. The build puts it under /sandbox/ (vite.config.ts), which every host
// serves with `default-src 'none'`: the driver reaches the network only through the page's
// permission gate and the bridge. In the Vite dev server it is not under /sandbox/ and has no policy.

runDriverWorker({ builtIn: (name) => createBuiltInDriver(name) });

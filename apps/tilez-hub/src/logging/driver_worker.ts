import { parentPort } from 'node:worker_threads';
import type { PageMessage, WorkerScope } from '@tilez/driver-host';
import { runDriverWorker } from '@tilez/driver-host/worker';
import { createBuiltInDriver } from '@tilez/drivers';

// A worker thread of the hub's logger (driver_threads.ts): runs one built-in driver, as the app's
// Worker does (apps/app/src/drivers/driver_worker.ts). Installed drivers are not run on the hub
// (docs/specs/data-logging.md DL-11). Built as driver-worker.cjs.

if (!parentPort) {
    throw new Error('driver-worker.cjs runs as a worker thread of the hub');
}

const port = parentPort;
const scope: WorkerScope = {
    postMessage: (message, transfer = []) => port.postMessage(message, transfer),
    onmessage: null,
};

port.on('message', (data: PageMessage) => scope.onmessage?.({ data }));
runDriverWorker({ builtIn: (name) => createBuiltInDriver(name), scope });

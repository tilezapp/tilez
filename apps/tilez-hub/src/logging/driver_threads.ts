import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createBridgeClient, type Bridge } from '@tilez/bridge';
import { createNodeBridgeHost } from '@tilez/bridge-node';
import type { PageMessage, WorkerLike, WorkerMessage } from '@tilez/driver-host';

// How the hub's logger runs drivers (docs/specs/data-logging.md DL-10): each in a Node worker thread,
// as the app runs each in a Worker, through the same driver host and its permission gate. Their
// network and storage go through a Node bridge host in this process, as a browser's do through the
// bridge module, with the hub's network policy (CASA_NET_ALLOW, CASA_NET_DENY).

/** The worker thread's file, built beside main.cjs (rolldown.config.mjs). */
export const DRIVER_WORKER_FILE = 'driver-worker.cjs';

/** A worker thread running `file`, as the driver host takes a Worker. */
export function createThreadWorker(file: string, name: string) : WorkerLike {
    const worker = new Worker(file, { name });
    const like: WorkerLike = {
        postMessage(message: PageMessage, transfer: ArrayBuffer[] = []) {
            worker.postMessage(message, transfer);
        },
        onmessage: null,
        onerror: null,
        terminate() {
            void worker.terminate();
        },
    };

    worker.on('message', (data: WorkerMessage) => like.onmessage?.({ data }));
    worker.on('error', (error) => like.onerror?.({ message: error.message }));

    return like;
}

/** The thread file next to the running server's. */
export function driverWorkerFile(serverDir: string) : string {
    return path.join(serverDir, DRIVER_WORKER_FILE);
}

export interface DriverBridge {
    bridge: Bridge;
    close() : void;
}

/** A bridge in this process for the logger's drivers: their storage in `storageRoot`, the network as the policy allows. */
export function createDriverBridge(options: { storageRoot: string; allowAddress: (address: string) => boolean; log: (message: string) => void }) : DriverBridge {
    let toClient: (frame: Uint8Array) => void = () => {};
    const host = createNodeBridgeHost((frame) => setImmediate(() => toClient(frame)), {
        storageRoot: options.storageRoot,
        allowAddress: options.allowAddress,
        deviceInfo: () => ({ platform: 'server', osVersion: process.platform, model: 'Tilez Hub' }),
        log: (message) => options.log(`logging: ${message}`),
    });
    const bridge = createBridgeClient({
        post: (frame) => setImmediate(() => host.receive(frame)),
        onFrame(listener) {
            toClient = listener;

            return () => {
                toClient = () => {};
            };
        },
    });

    return { bridge, close: () => host.closeAll() };
}

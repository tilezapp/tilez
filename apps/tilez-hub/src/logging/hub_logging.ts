import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { TimeSeriesDB } from '@tilez/iridium-ts';
import { startDriverHost, type DriverHostLink } from '@tilez/driver-host';
import { driverSecretKeys } from '@tilez/drivers/config';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { withoutPlaceholders } from '@tilez/model';
import type { DashboardStore, SecretStore } from '@tilez/server-core';
import { quietLog } from '@tilez/util';
import { createDriverBridge, createThreadWorker, driverWorkerFile } from './driver_threads.ts';
import { createHistory } from './history.ts';
import { createInfluxSink } from './influx.ts';
import { createLoggingModule, type LoggingModule } from './logging_module.ts';
import { nameFromDriver } from './value_names.ts';
import { createLoggingStore, type LoggedConnection } from './logging_store.ts';

// The logging module as the hub runs it: its files in the data folder (logging.json, history.db, the
// drivers' own storage under logging/), its drivers in worker threads through a bridge in this
// process, with the hub's network policy (docs/specs/data-logging.md DL-10).

/** How long a driver's line, written once, stays out of the hub's log when it comes again. */
const QUIET_MS = 60 * 60_000;

export interface HubLoggingOptions {
    dataDir: string;
    /** The hub's dashboards, credentials included. */
    dashboards: DashboardStore;
    /** Where credentials are kept apart (CASA_SECRETS=store); undefined: in logging.json. */
    secrets: SecretStore | undefined;
    allowAddress: (address: string) => boolean;
    /** The folder of the running server, where driver-worker.cjs is. */
    serverDir: string;
    /** The port the hub listens on, for pushing devices (DL-13). */
    port?: number;
    log: (message: string) => void;
}

/** A file's size; 0 when there is none. */
function fileBytes(file: string) : number {
    try {
        return statSync(file).size;
    } catch {
        // Not made yet (the write-ahead log, between checkpoints).
        return 0;
    }
}

export function createHubLogging(options: HubLoggingOptions) : LoggingModule {
    const { dataDir, log } = options;
    const workerFile = driverWorkerFile(options.serverDir);
    const store = createLoggingStore(dataDir, options.secrets ? { store: options.secrets, secretKeysOf: driverSecretKeys } : undefined);

    mkdirSync(dataDir, { recursive: true });

    const db = new TimeSeriesDB(path.join(dataDir, 'history.db'));
    const influx = createInfluxSink({ log });
    const driverBridge = createDriverBridge({ storageRoot: path.join(dataDir, 'logging'), allowAddress: options.allowAddress, log });
    /** The drivers running, by connection, to ask what they call a source. */
    const links = new Map<string, DriverHostLink>();
    /**
     * The receiving connections' drivers (DL-13), by connection, with the configuration each was started
     * with: one per connection, started at its first push, and again when its configuration changed.
     */
    const receivers = new Map<string, { started: string; link: DriverHostLink }>();
    const receiverOf = (id: string, connection: LoggedConnection) : DriverHostLink => {
        const started = JSON.stringify(connection);
        const running = receivers.get(id);

        if (running?.started === started) {
            return running.link;
        }

        running?.link.dispose();

        const manifest = BUILT_IN_MANIFESTS[connection.driver as keyof typeof BUILT_IN_MANIFESTS];
        const link = startDriverHost({
            bridge: driverBridge.bridge,
            createWorker: (name) => createThreadWorker(workerFile, name),
            connection: id,
            driver: { kind: 'builtIn', name: connection.driver },
            permissions: manifest.permissions,
            config: withoutPlaceholders(connection.config),
            sources: [],
            // Its readings go to the history from each push's answer, not through the runtime.
            events: { readings() {}, failed() {} },
            log: quietLog((message) => log(`logging: ${message}`), { windowMs: QUIET_MS }),
        });

        receivers.set(id, { started, link });

        return link;
    };

    return createLoggingModule({
        store,
        dashboards: options.dashboards,
        history: createHistory(db, { onWrite: (points) => influx.add(points) }),
        influx,
        startDriver(id, connection, sources, events) {
            const manifest = Object.hasOwn(BUILT_IN_MANIFESTS, connection.driver) ? BUILT_IN_MANIFESTS[connection.driver as keyof typeof BUILT_IN_MANIFESTS] : undefined;

            if (!manifest) {
                // Installed drivers are not run on the hub (DL-11); none is copied in, but a file can name one.
                const reason = `"${connection.driver}" is not a built-in driver: it cannot be logged on the hub yet`;

                return {
                    async refresh(sourceIds) {
                        for (const sourceId of sourceIds) {
                            events.failed(sourceId, reason);
                        }
                    },
                    dispose() {},
                };
            }

            const link = startDriverHost({
                bridge: driverBridge.bridge,
                createWorker: (name) => createThreadWorker(workerFile, name),
                connection: id,
                driver: { kind: 'builtIn', name: connection.driver },
                permissions: manifest.permissions,
                config: withoutPlaceholders(connection.config),
                sources,
                events,
                // A system that cannot be reached is tried for ever: its lines once an hour, not each time.
                log: quietLog((message) => log(`logging: ${message}`), { windowMs: QUIET_MS }),
            });

            links.set(id, link);

            return {
                refresh: (sourceIds) => link.refresh(sourceIds),
                ...(link.command ? { command: link.command.bind(link) } : {}),
                dispose() {
                    if (links.get(id) === link) {
                        links.delete(id);
                    }

                    link.dispose();
                },
            };
        },
        nameOf(connection, driver, sourceOptions) {
            const link = links.get(connection);

            return link ? nameFromDriver(driver, sourceOptions, (parameter) => link.ask({ kind: 'choices', parameter, chosen: { ...sourceOptions } })) : Promise.resolve(undefined);
        },
        ...(options.port !== undefined ? { port: options.port } : {}),
        receive: (id, connection, request) => receiverOf(id, connection).ask({ kind: 'receive', request }),
        fieldsOf: (id, connection) => receiverOf(id, connection).ask({ kind: 'choices', parameter: 'attribute', chosen: {} }),
        log,
        onClose() {
            for (const { link } of receivers.values()) {
                link.dispose();
            }

            receivers.clear();
            driverBridge.close();
        },
        historyBytes: () => ['history.db', 'history.db-wal'].reduce((total, file) => total + fileBytes(path.join(dataDir, file)), 0),
    });
}

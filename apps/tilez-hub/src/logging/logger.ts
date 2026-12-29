import type { DataSource, Reading } from '@tilez/driver-sdk';
import { refreshIntervalS } from '@tilez/drivers/config';
import { transformValue } from '@tilez/layout';
import { createRuntime, type DriverEvents, type DriverLink, type RuntimeSource, type SourceStatus } from '@tilez/runtime';
import type { History } from './history.ts';
import { tagsOf } from './logging_edits.ts';
import type { LoggedConnection, LoggingConfig } from './logging_store.ts';
import { isReceiving } from './push.ts';

// The hub's logger (docs/specs/data-logging.md §4.1, §4.2): the runtime the app uses, with every
// logged value as a source, always in use and in the foreground (DL-12), one driver per connection
// of the logger's (DL-10). A connection's values due together are read in one call (DL-5); a live
// driver's changes come as they happen, and it is read at its interval besides (DL-6). Each reading
// becomes a number (DL-9), goes through the value's transform, and into the history (DL-7).

/** How a logged value is doing, for the admin page (DL-8). */
export interface ValueStatus {
    signature: string;
    name: string;
    connection: string;
    status: SourceStatus | 'off' | 'not a number';
    failure?: string;
    /** The last value read, transformed, and when. */
    last?: { value: number; at: number };
}

export interface LoggerOptions {
    config: LoggingConfig;
    history: History;
    /** Starts the driver of one of the logger's connections, as the runtime's link to it. */
    startDriver(id: string, connection: LoggedConnection, sources: readonly DataSource[], events: DriverEvents) : DriverLink;
    /** A value's first reading gave no number (DL-4); the caller marks it. */
    onNotNumber(signature: string) : void;
    now?: () => number;
    /** The runtime's; 0 in tests, which call `tick`. */
    tickMs?: number;
    /**
     * The last value read of each value, by its signature: the caller's, kept across the logger's
     * starts, so that a change on the admin page does not show the others as waiting.
     */
    lastRead?: Map<string, { value: number; at: number }>;
}

export interface Logger {
    /** How each value of `current` is doing; the configuration may have changed since the start (a value marked). */
    status(current: LoggingConfig) : ValueStatus[];
    /** Looks for due values now (tests). */
    tick() : void;
    dispose() : void;
}

const ON_OFF: Readonly<Record<string, number>> = { on: 1, off: 0, true: 1, false: 0, open: 1, closed: 0 };

/** A pushed value not pushed for this long is late (a station pushes every minute or so). */
export const PUSH_LATE_MS = 15 * 60_000;

/**
 * The number a source's readings give (DL-9): a single reading's number, a number in text, or on and
 * off as 1 and 0. Null for anything else, a list of readings (a history) included.
 */
export function numberOf(readings: readonly Reading[] | null | undefined) : number | null {
    if (readings?.length !== 1) {
        return null;
    }

    const value = readings[0]?.value;

    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }

    if (typeof value === 'boolean') {
        return value ? 1 : 0;
    }

    if (typeof value === 'string' && value.trim() !== '') {
        const number = Number(value);

        return Number.isFinite(number) ? number : (ON_OFF[value.trim().toLowerCase()] ?? null);
    }

    return null;
}

export function startLogger(options: LoggerOptions) : Logger {
    const { config, history } = options;
    const now = options.now ?? (() => Date.now());
    // A receiving connection's values come with its device's pushes (DL-13), which the module keeps: not read.
    const read = config.values.filter((value) => !value.off && !value.notNumber && config.connections[value.connection] && !isReceiving(config.connections[value.connection]!.driver));
    const byConnection = new Map<string, DataSource[]>();
    const sources: RuntimeSource[] = [];

    for (const value of read) {
        const connection = config.connections[value.connection]!;
        const list = byConnection.get(value.connection) ?? [];

        list.push({ ...value.options, id: value.signature });
        byConnection.set(value.connection, list);
        sources.push({ key: value.signature, connection: value.connection, sourceId: value.signature, intervalS: refreshIntervalS(connection.driver, connection.config) });
    }

    const runtime = createRuntime({
        sources,
        now,
        ...(options.tickMs !== undefined ? { tickMs: options.tickMs } : {}),
        connect: (id, events) => options.startDriver(id, config.connections[id]!, byConnection.get(id) ?? [], events),
    });
    const lastSeen = new Map<string, Reading[] | null>();
    const lastRead = options.lastRead ?? new Map<string, { value: number; at: number }>();
    /** Values found to give no number: read on with the others until the next start, but not kept. */
    const notNumbers = new Set<string>();
    const unsubscribes = read.map((value) =>
        runtime.subscribe(value.signature, () => {
            const { readings } = runtime.state(value.signature);

            // Status changes call too; only new readings count.
            if (readings === undefined || readings === null || lastSeen.get(value.signature) === readings) {
                return;
            }

            lastSeen.set(value.signature, readings);

            const number = numberOf(readings);

            if (notNumbers.has(value.signature)) {
                return;
            }

            if (number === null) {
                // Never a number: not one to log. One that gave numbers before is only missing now.
                if (!lastRead.has(value.signature) && history.latest(tagsOf(value)) === undefined) {
                    notNumbers.add(value.signature);
                    options.onNotNumber(value.signature);
                }

                return;
            }

            const transformed = transformValue(number, value.transform);

            if (transformed === null) {
                return;
            }

            const at = now();

            lastRead.set(value.signature, { value: transformed, at });
            history.record(tagsOf(value), transformed, at);
        }),
    );

    return {
        status(current) {
            return current.values.map((value) => {
                const base = { signature: value.signature, name: value.name, connection: value.connection };

                if (value.off) {
                    return { ...base, status: 'off' as const };
                }

                if (value.notNumber) {
                    return { ...base, status: 'not a number' as const };
                }

                const read = lastRead.get(value.signature);
                const last = read ?? history.latest(tagsOf(value));

                if (isReceiving(current.connections[value.connection]?.driver ?? '')) {
                    const status = !last ? 'waiting' as const : now() - last.at > PUSH_LATE_MS ? 'stale' as const : 'ok' as const;

                    return { ...base, status, ...(last ? { last } : {}) };
                }

                const state = runtime.state(value.signature);
                // Read before the logger started again (a change): not waiting for a first reading.
                const status = state.status === 'waiting' && read ? 'ok' : state.status;

                return { ...base, status, ...(state.failure ? { failure: state.failure } : {}), ...(last ? { last } : {}) };
            });
        },

        tick: () => runtime.tick(),

        dispose() {
            for (const unsubscribe of unsubscribes) {
                unsubscribe();
            }

            runtime.dispose();
        },
    };
}

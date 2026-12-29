import type { Choice, DataSource, FormPath, HostTls, PushAnswer, PushRequest, Reading, SourceDescription, SourceOptions, TestResult } from '@tilez/driver-sdk';

/**
 * Messages between the page (`driver_host.ts`) and a driver Worker (`worker_runtime.ts`). The
 * Worker has no network access of its own; every `Host` call that leaves it is a `call` message,
 * which the page checks with the permission gate before it reaches the bridge.
 */

/** How the Worker gets its driver: one built into the app, or the code of an installed one. */
export type DriverCode = { kind: 'builtIn'; name: string } | { kind: 'module'; code: string };

/** An HTTP request from the Worker, for `fetch` and `stream`. */
export interface HttpCall {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: Uint8Array;
    timeoutMs?: number;
    redirect?: 'manual';
    tls?: HostTls;
}

export type HostCall =
    | ({ op: 'fetch' } & HttpCall)
    /** Answered once the head has arrived; the body follows as the socket's `message` events, its end as `close`. */
    | ({ op: 'stream' } & HttpCall)
    | { op: 'ws.open'; url: string; headers?: Record<string, string>; protocols?: string[] }
    | { op: 'tcp.open'; host: string; port: number }
    | { op: 'socket.send'; socket: number; data: string | Uint8Array }
    | { op: 'socket.close'; socket: number }
    | { op: 'storage.get'; key: string }
    | { op: 'storage.set'; key: string; value: string }
    | { op: 'storage.remove'; key: string };

/** What each call answers with. */
export interface HostCallResults {
    fetch: { status: number; headers: Record<string, string>; body: Uint8Array };
    stream: { socket: number; status: number; headers: Record<string, string> };
    'ws.open': { socket: number; protocol: string };
    'tcp.open': { socket: number };
    'socket.send': null;
    'socket.close': null;
    'storage.get': { value: string | null };
    'storage.set': null;
    'storage.remove': null;
}

/** What the page asks a driver about its sources (dashboard-editor spec §6.1). */
export type DriverQuestion =
    | { kind: 'choices'; parameter: string; chosen: SourceOptions; path?: FormPath }
    | { kind: 'form'; path: FormPath; chosen: SourceOptions }
    | { kind: 'describe'; options: SourceOptions }
    | { kind: 'test' }
    /** A device's push, for a receiving driver on the hub (data-logging.md DL-13). */
    | { kind: 'receive'; request: PushRequest };

/** What each question is answered with. */
export interface DriverAnswers {
    choices: Choice[];
    /** The JSON Schema of a sub-form the driver gives at run time. */
    form: Record<string, unknown>;
    describe: SourceDescription;
    test: TestResult;
    receive: PushAnswer;
}

export type CallReply = { type: 'reply'; id: number; ok: true; value: unknown } | { type: 'reply'; id: number; ok: false; error: string };

export type SocketEvent =
    | { type: 'socket'; socket: number; event: 'message'; data: string | Uint8Array }
    | { type: 'socket'; socket: number; event: 'close'; reason?: string };

export type PageMessage =
    | { type: 'init'; driver: DriverCode; config: Record<string, unknown> }
    | { type: 'register'; source: DataSource }
    /** Refresh these sources; the Worker answers `refreshed` with the same id when the driver is done. */
    | { type: 'refresh'; id: number; sourceIds: string[] }
    /** Run a command for a source; the Worker answers `commanded` with the same id. */
    | { type: 'command'; id: number; sourceId: string; name: string; arg?: unknown }
    /** A question about the driver's sources; the Worker answers `answer` with the same id. */
    | { type: 'ask'; id: number; question: DriverQuestion }
    | CallReply
    | SocketEvent;

export type WorkerMessage =
    | { type: 'call'; id: number; call: HostCall }
    | { type: 'readings'; sourceId: string; readings: Reading[] | null }
    | { type: 'failed'; sourceId: string; reason: string }
    | { type: 'refreshed'; id: number }
    /** `done`: what `driver.command` returned (false: it does not know the command). */
    | { type: 'commanded'; id: number; ok: true; done: boolean }
    | { type: 'commanded'; id: number; ok: false; error: string }
    | { type: 'answer'; id: number; ok: true; value: unknown }
    | { type: 'answer'; id: number; ok: false; error: string }
    | { type: 'log'; message: string };

/** The page's view of a Worker, so that tests can run the Worker side in-process. */
export interface WorkerLike {
    postMessage(message: PageMessage, transfer?: ArrayBuffer[]) : void;
    onmessage: ((event: { data: WorkerMessage }) => void) | null;
    onerror: ((event: { message?: string }) => void) | null;
    terminate() : void;
}

/** The Worker's view of the page. */
export interface WorkerScope {
    postMessage(message: WorkerMessage, transfer?: ArrayBuffer[]) : void;
    onmessage: ((event: { data: PageMessage }) => void) | null;
}

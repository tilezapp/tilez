import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBridgeClient, type Bridge, type FrameTransport } from '@tilez/bridge';
import { createNodeBridgeHost, type NodeBridgeHost } from '@tilez/bridge-node';
import { DEVICE_CA, DEVICE_CERT, DEVICE_KEY, DEVICE_NAME } from '@tilez/bridge-node/conformance';
import type { Choice, DataSource, Driver, DriverDevice, DriverPermissions, FormPath, Host, Reading, SourceOptions, TestResult } from '@tilez/driver-sdk';
import { startDriverHost, startDriverProbe } from '../../src/page/driver_host.ts';
import type { PageMessage, WorkerLike, WorkerMessage, WorkerScope } from '../../src/messages.ts';
import { runDriverWorker } from '../../src/worker/worker_runtime.ts';

// The denial test on the Node host (the Electron shell's and the companion server's): a driver in
// the driver host, with the real bridge, reaches its declared host and is refused everything else,
// and nothing it was refused reaches the network.

/** The Worker side in this process, with messages cloned and delivered later, as a Worker would. */
function inProcessWorker(builtIn: (name: string) => Driver | undefined) : WorkerLike {
    let terminated = false;
    const page: WorkerLike = {
        postMessage(message: PageMessage) {
            const copy = structuredClone(message);
            setImmediate(() => !terminated && scope.onmessage?.({ data: copy }));
        },
        onmessage: null,
        onerror: null,
        terminate() {
            terminated = true;
        },
    };
    const scope: WorkerScope = {
        postMessage(message: WorkerMessage) {
            const copy = structuredClone(message);
            setImmediate(() => !terminated && page.onmessage?.({ data: copy }));
        },
        onmessage: null,
    };
    runDriverWorker({ builtIn, scope });

    return page;
}

const attempt = async (action: () => Promise<unknown>) : Promise<string> => {
    try {
        const result = await action();

        return `allowed${typeof result === 'string' ? ` ${result}` : ''}`;
    } catch (error) {
        return `refused: ${error instanceof Error ? error.message : String(error)}`;
    }
};

/** Tries everything a driver might, and reports each outcome as its source's reading. */
class ProbeDriver implements Driver {
    #host!: Host;
    #base = '';
    #results: Record<string, string> = {};

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
        this.#base = String(config.url);
    }

    register(_source: DataSource) : void {}

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const host = this.#host;
        const port = new URL(this.#base).port;
        this.#results = {
            declared: await attempt(async () => String((await host.fetch(`${this.#base}/allowed`)).status)),
            otherName: await attempt(() => host.fetch(`http://localhost:${port}/by-name`)),
            lookalike: await attempt(() => host.fetch(`http://127.0.0.1.nip.io:${port}/lookalike`)),
            userinfo: await attempt(() => host.fetch(`http://127.0.0.1@localhost:${port}/userinfo`)),
            ws: await attempt(() => host.ws(`ws://127.0.0.1:${port}/`)),
            tcp: await attempt(() => host.tcp('127.0.0.1', Number(port))),
            storage: await attempt(async () => {
                await host.storage.set('token', 'kept');

                return (await host.storage.get('token')) ?? 'missing';
            }),
            storageEscape: await attempt(() => host.storage.set('../dashboard.json', '{}')),
        };
        for (const source of due) {
            host.notify(source);
        }
    }

    async read(_source: DataSource) : Promise<Reading[] | null> {
        return [{ value: this.#results }];
    }

    async dispose() : Promise<void> {}
}

describe('driver host on the Node bridge host: the denial test', () => {
    const requests: string[] = [];
    const logged: string[] = [];
    let server: http.Server;
    let base: string;
    let storageRoot: string;
    let bridgeHost: NodeBridgeHost;
    let bridge: Bridge;

    beforeAll(async () => {
        server = http.createServer((request, response) => {
            requests.push(request.url ?? '');
            response.end('ok');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        storageRoot = await mkdtemp(path.join(os.tmpdir(), 'casa-driver-host-'));
        let toApp: (frame: Uint8Array) => void = () => {};
        bridgeHost = createNodeBridgeHost((frame) => setImmediate(() => toApp(frame)), { storageRoot, log: (message) => logged.push(message) });
        const transport: FrameTransport = {
            post: (frame) => setImmediate(() => bridgeHost.receive(frame)),
            onFrame(listener) {
                toApp = listener;

                return () => {};
            },
        };
        bridge = createBridgeClient(transport);
    });

    afterAll(async () => {
        bridgeHost.closeAll();
        await new Promise((resolve) => server.close(resolve));
        await rm(storageRoot, { recursive: true, force: true });
    });

    it('reaches the declared host and nothing else', async () => {
        const permissions: DriverPermissions = { hosts: [], configHosts: ['url'], ws: false, tcp: false };
        const readings = new Map<string, Reading[] | null>();
        const failures: string[] = [];
        const link = startDriverHost({
            bridge,
            createWorker: () => inProcessWorker((name) => (name === 'probe' ? new ProbeDriver() : undefined)),
            connection: 'probe-1',
            driver: { kind: 'builtIn', name: 'probe' },
            permissions,
            config: { url: base },
            sources: [{ id: 'all' }],
            events: {
                readings: (sourceId, value) => readings.set(sourceId, value),
                failed: (sourceId, reason) => failures.push(`${sourceId}: ${reason}`),
            },
            log: (message) => logged.push(message),
        });

        await link.refresh(['all']);
        link.dispose();

        expect(failures).toEqual([]);
        const results = readings.get('all')?.[0]?.value as Record<string, string>;
        expect(results.declared).toBe('allowed 200');
        expect(results.otherName).toMatch(/^refused: not permitted: localhost is not among/);
        expect(results.lookalike).toMatch(/^refused: not permitted: 127\.0\.0\.1\.nip\.io/);
        expect(results.userinfo).toMatch(/^refused: not permitted: localhost/);
        expect(results.ws).toBe('refused: not permitted: this driver may not open WebSocket connections');
        expect(results.tcp).toBe('refused: not permitted: this driver may not open TCP connections');
        expect(results.storage).toBe('allowed kept');
        expect(results.storageEscape).toBe('refused: not a valid storage key: ../dashboard.json');

        // Only the declared request reached the network.
        expect(requests).toEqual(['/allowed']);
        expect(await readFile(path.join(storageRoot, 'driver-data', 'probe-1', 'token'), 'utf8')).toBe('kept');
        // Every refusal of the gate is logged.
        expect(logged.filter((line) => line.startsWith('connection probe-1: refused')).length).toBe(5);
    });

    it('runs commands in the driver, through the gate', async () => {
        /** A light whose commands are requests to its device. */
        class LightDriver implements Driver {
            #host!: Host;
            #base = '';

            async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
                this.#host = host;
                this.#base = String(config.url);
            }

            register(_source: DataSource) : void {}

            async read(_source: DataSource) : Promise<Reading[] | null> {
                return null;
            }

            async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
                if (name === 'leak') {
                    await this.#host.fetch(`http://localhost:${new URL(this.#base).port}/leak`);
                }
                if (name !== 'on' && name !== 'off') {
                    return false;
                }

                const response = await this.#host.fetch(`${this.#base}/devices/${String(source?.device)}/${name}?level=${String(arg ?? '')}`);

                return response.ok;
            }

            async dispose() : Promise<void> {}
        }

        requests.length = 0;
        const link = startDriverHost({
            bridge,
            createWorker: () => inProcessWorker((name) => (name === 'light' ? new LightDriver() : undefined)),
            connection: 'lights',
            driver: { kind: 'builtIn', name: 'light' },
            permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false },
            config: { url: base },
            sources: [{ id: 'kitchen', device: 42 }],
            events: { readings: () => {}, failed: () => {} },
            log: (message) => logged.push(message),
        });

        expect(await link.command?.('kitchen', 'on', 80)).toBe(true);
        expect(await link.command?.('kitchen', 'blink')).toBe(false);
        await expect(link.command?.('kitchen', 'leak')).rejects.toThrow(/^not permitted: localhost/);
        await expect(link.command?.('hallway', 'on')).rejects.toThrow('no source hallway');
        link.dispose();
        await expect(link.command?.('kitchen', 'off')).rejects.toThrow('the connection was closed');

        expect(requests).toEqual(['/devices/42/on?level=80']);
    });

    it('streams a body as it comes, until it ends or the driver closes it (hue-driver HU-11a)', async () => {
        let closedByServer: () => void = () => {};
        const serverClosed = new Promise<void>((resolve) => {
            closedByServer = resolve;
        });
        const events = http.createServer((request, response) => {
            // The first piece goes with the head: it must not be lost while the driver gets its answer.
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.write('data: one\n\n');
            if (request.url === '/short') {
                setTimeout(() => response.end('data: two\n\n'), 20);
            } else {
                response.on('close', closedByServer);
            }
        });
        await new Promise<void>((resolve) => events.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${(events.address() as AddressInfo).port}`;

        /** Reads the short stream to its end, the long one until its first piece, then closes it. */
        class StreamDriver implements Driver {
            #host!: Host;
            #results: Record<string, string> = {};

            async init(_config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
                this.#host = host;
            }

            register(_source: DataSource) : void {}

            async refresh(due: readonly DataSource[]) : Promise<void> {
                const read = async (path: string, closeAfterFirst: boolean) : Promise<string> => {
                    const stream = await this.#host.stream(`${url}${path}`);
                    let text = `${stream.status} ${stream.headers['content-type']}: `;

                    return new Promise<string>((resolve) => {
                        stream.onData((data) => {
                            text += new TextDecoder().decode(data).replace(/\n/g, '|');
                            if (closeAfterFirst) {
                                void stream.close();
                            }
                        });
                        stream.onClose((reason) => resolve(`${text} closed${reason ? `: ${reason}` : ''}`));
                    });
                };
                this.#results = {
                    short: await read('/short', false),
                    closed: await read('/long', true),
                    undeclared: await attempt(() => this.#host.stream('http://localhost:1/')),
                };
                for (const source of due) {
                    this.#host.notify(source);
                }
            }

            async read(_source: DataSource) : Promise<Reading[] | null> {
                return [{ value: this.#results }];
            }

            async dispose() : Promise<void> {}
        }

        const readings = new Map<string, Reading[] | null>();
        const link = startDriverHost({
            bridge,
            createWorker: () => inProcessWorker((name) => (name === 'stream' ? new StreamDriver() : undefined)),
            connection: 'stream',
            driver: { kind: 'builtIn', name: 'stream' },
            permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false },
            config: { url },
            sources: [{ id: 'all' }],
            events: { readings: (sourceId, value) => readings.set(sourceId, value), failed: () => {} },
            log: (message) => logged.push(message),
        });

        await link.refresh(['all']);
        // The driver's close reached the server: it is not left holding the stream.
        await serverClosed;
        link.dispose();
        events.closeAllConnections();
        await new Promise((resolve) => events.close(resolve));

        const results = readings.get('all')?.[0]?.value as Record<string, string>;
        expect(results.short).toBe('200 text/event-stream: data: one||data: two|| closed');
        expect(results.closed).toBe('200 text/event-stream: data: one|| closed');
        expect(results.undeclared).toMatch(/^refused: not permitted: localhost/);
    });

    it('passes a request\'s own trust to the bridge (hue-driver HU-11)', async () => {
        const device = https.createServer({ key: DEVICE_KEY, cert: DEVICE_CERT }, (_request, response) => response.end('ok'));
        await new Promise<void>((resolve) => device.listen(0, '127.0.0.1', resolve));
        const url = `https://127.0.0.1:${(device.address() as AddressInfo).port}/`;

        /** Asks the device with its own authority and name, then without. */
        class DeviceDriver implements Driver {
            #host!: Host;
            #results: Record<string, string> = {};

            async init(_config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
                this.#host = host;
            }

            register(_source: DataSource) : void {}

            async refresh(due: readonly DataSource[]) : Promise<void> {
                const host = this.#host;
                this.#results = {
                    trusted: await attempt(async () => (await host.fetch(url, { tls: { ca: [DEVICE_CA], serverName: DEVICE_NAME } })).text()),
                    untrusted: await attempt(() => host.fetch(url)),
                };
                for (const source of due) {
                    host.notify(source);
                }
            }

            async read(_source: DataSource) : Promise<Reading[] | null> {
                return [{ value: this.#results }];
            }

            async dispose() : Promise<void> {}
        }

        const readings = new Map<string, Reading[] | null>();
        const link = startDriverHost({
            bridge,
            createWorker: () => inProcessWorker((name) => (name === 'device' ? new DeviceDriver() : undefined)),
            connection: 'device',
            driver: { kind: 'builtIn', name: 'device' },
            permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false },
            config: { url },
            sources: [{ id: 'all' }],
            events: { readings: (sourceId, value) => readings.set(sourceId, value), failed: () => {} },
            log: (message) => logged.push(message),
        });

        await link.refresh(['all']);
        link.dispose();
        device.closeAllConnections();
        await new Promise((resolve) => device.close(resolve));

        const results = readings.get('all')?.[0]?.value as Record<string, string>;
        expect(results.trusted).toBe('allowed ok');
        expect(results.untrusted).toMatch(/^refused: .*certificate/);
    });

    it('fails the due sources of a driver that does not start', async () => {
        const failures: string[] = [];
        const link = startDriverHost({
            bridge,
            createWorker: () => inProcessWorker(() => undefined),
            connection: 'missing',
            driver: { kind: 'builtIn', name: 'nothing' },
            permissions: { hosts: [], configHosts: [], ws: false, tcp: false },
            config: {},
            sources: [{ id: 'a' }],
            events: { readings: () => {}, failed: (sourceId, reason) => failures.push(`${sourceId}: ${reason}`) },
            log: () => {},
        });

        await link.refresh(['a']);
        link.dispose();

        expect(failures).toEqual(['a: the driver did not start: no built-in driver named "nothing"']);
    });

    it('answers questions about sources, through the gate (M-2, M-5, M-7)', async () => {
        /** A hub whose devices come from its API, and whose test reads it once. */
        class HubDriver implements Driver {
            #host!: Host;
            #base = '';

            async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
                this.#host = host;
                this.#base = String(config.url);
            }

            register(_source: DataSource) : void {}

            async read(_source: DataSource) : Promise<Reading[] | null> {
                return null;
            }

            async choices(parameter: string, chosen: SourceOptions, path?: FormPath) : Promise<Choice[]> {
                if (path !== undefined) {
                    return [{ value: path.join('/'), label: `${parameter} in ${JSON.stringify(chosen)}` }];
                }
                if (parameter === 'leak') {
                    await this.#host.fetch(`http://localhost:${new URL(this.#base).port}/leak`);
                }
                if (parameter === 'slow') {
                    await new Promise(() => {});
                }

                await this.#host.fetch(`${this.#base}/choices/${parameter}`);

                return parameter === 'device' ? [{ value: '7', label: 'Kitchen' }] : [{ value: 'switch', label: 'switch', detail: `of ${String(chosen.device)}` }];
            }

            async test() : Promise<TestResult> {
                return { ok: true, detail: 'Read 1 device.' };
            }

            async describeForm(path: FormPath, chosen: SourceOptions) : Promise<Record<string, unknown>> {
                return { type: 'object', title: `settings of ${String(chosen.device)} at ${path.join('/')}`, properties: { level: { type: 'number' } } };
            }

            async dispose() : Promise<void> {}
        }

        requests.length = 0;
        const probe = startDriverProbe({
            bridge,
            createWorker: () => inProcessWorker((name) => (name === 'hub' ? new HubDriver() : undefined)),
            connection: 'hub',
            driver: { kind: 'builtIn', name: 'hub' },
            permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false },
            config: { url: base },
            log: (message) => logged.push(message),
            askTimeoutMs: 300,
        });

        expect(await probe.ask({ kind: 'choices', parameter: 'device', chosen: {} })).toEqual([{ value: '7', label: 'Kitchen' }]);
        expect(await probe.ask({ kind: 'choices', parameter: 'attribute', chosen: { device: '7' } })).toEqual([{ value: 'switch', label: 'switch', detail: 'of 7' }]);
        expect(await probe.ask({ kind: 'test' })).toEqual({ ok: true, detail: 'Read 1 device.' });
        // A field of a sub-form (spec §5.6): its path, and the whole value so far.
        expect(await probe.ask({ kind: 'choices', parameter: 'tag', chosen: { where: [{}] }, path: ['where', 0, 'tag'] })).toEqual([{ value: 'where/0/tag', label: 'tag in {"where":[{}]}' }]);
        expect(await probe.ask({ kind: 'form', path: ['settings'], chosen: { device: '7' } })).toEqual({ type: 'object', title: 'settings of 7 at settings', properties: { level: { type: 'number' } } });
        await expect(probe.ask({ kind: 'choices', parameter: 'leak', chosen: {} })).rejects.toThrow(/^not permitted: localhost/);
        await expect(probe.ask({ kind: 'describe', options: {} })).rejects.toThrow('this driver does not describe its sources');
        await expect(probe.ask({ kind: 'choices', parameter: 'slow', chosen: {} })).rejects.toThrow('the driver did not answer within 0.3 s');
        probe.dispose();
        await expect(probe.ask({ kind: 'test' })).rejects.toThrow('the connection was closed');

        expect(requests).toEqual(['/choices/device', '/choices/attribute']);
    });

    it('answers devices from listDevices for a driver without choices, and a failed start in the test', async () => {
        class OldHubDriver implements Driver {
            async init() : Promise<void> {}
            register(_source: DataSource) : void {}
            async read(_source: DataSource) : Promise<Reading[] | null> {
                return null;
            }
            async listDevices() : Promise<DriverDevice[]> {
                return [{ id: '3', name: 'Hall', kind: 'Dimmer', place: 'Hallway' }, { id: '4', name: 'Porch' }];
            }
            async dispose() : Promise<void> {}
        }

        const old = startDriverProbe({
            bridge,
            createWorker: () => inProcessWorker(() => new OldHubDriver()),
            connection: 'old',
            driver: { kind: 'builtIn', name: 'old' },
            permissions: { hosts: [], configHosts: [], ws: false, tcp: false },
            config: {},
            log: () => {},
        });
        expect(await old.ask({ kind: 'choices', parameter: 'device', chosen: {} })).toEqual([
            { value: '3', label: 'Hall', detail: 'Dimmer · Hallway' },
            { value: '4', label: 'Porch' },
        ]);
        await expect(old.ask({ kind: 'choices', parameter: 'attribute', chosen: { device: '3' } })).rejects.toThrow('this driver lists no values for "attribute"');
        await expect(old.ask({ kind: 'test' })).rejects.toThrow('this driver offers no test');
        await expect(old.ask({ kind: 'form', path: ['settings'], chosen: {} })).rejects.toThrow('this driver gives no forms of its own');
        old.dispose();

        const missing = startDriverProbe({
            bridge,
            createWorker: () => inProcessWorker(() => undefined),
            connection: 'missing',
            driver: { kind: 'builtIn', name: 'nothing' },
            permissions: { hosts: [], configHosts: [], ws: false, tcp: false },
            config: {},
            log: () => {},
        });
        expect(await missing.ask({ kind: 'test' })).toEqual({ ok: false, reason: 'no built-in driver named "nothing"' });
        await expect(missing.ask({ kind: 'choices', parameter: 'device', chosen: {} })).rejects.toThrow('the driver did not start: no built-in driver named "nothing"');
        missing.dispose();
    });
});

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createBridgeClient, runConformance, type Bridge, type FrameTransport } from '@tilez/bridge';
import { startConformanceServer, type ConformanceServer } from '@tilez/bridge-node/conformance';
import { browserSystem, readBridgeConfig, removeBrowserCopies, showingOf } from '../../src/bridge/bridge_module.ts';
import { startTestService, type TestService } from '../support/test_service.ts';

// The bridge module as a browser uses it: a WebSocket to /bridge with the session cookie, from a
// page of the server (Origin).

interface Connection {
    bridge: Bridge;
    socket: WebSocket;
    closed: Promise<number>;
}

function openSocket(casa: TestService, token: string | undefined, origin = casa.origin) : WebSocket {
    return new WebSocket(`${casa.origin.replace(/^http/, 'ws')}/bridge`, {
        headers: { ...(token ? { Cookie: `casa_session=${token}` } : {}), Origin: origin },
    });
}

/** The status the server refused the WebSocket with. */
function refusal(socket: WebSocket) : Promise<number> {
    return new Promise((resolve, reject) => {
        socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
        socket.once('open', () => reject(new Error('opened')));
    });
}

async function connect(casa: TestService, token: string) : Promise<Connection> {
    const socket = openSocket(casa, token);
    socket.binaryType = 'nodebuffer';
    await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
    });
    const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
    const transport: FrameTransport = {
        post: (frame) => socket.send(frame),
        onFrame(listener) {
            const onMessage = (data: Buffer) : void => listener(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            socket.on('message', onMessage);

            return () => socket.off('message', onMessage);
        },
        onReset(listener) {
            const onClose = () : void => listener('socket closed');
            socket.on('close', onClose);

            return () => socket.off('close', onClose);
        },
    };

    return { bridge: createBridgeClient(transport), socket, closed };
}

describe('bridge module', () => {
    let peers: ConformanceServer;
    let casa: TestService;
    let token: string;

    beforeAll(async () => {
        peers = await startConformanceServer();
        // The peers are on this machine, which the default policy keeps the bridge away from.
        casa = await startTestService({ env: { CASA_NET_ALLOW: '127.0.0.1,::1' } });
        token = await casa.pairBrowser('Suite');
    });

    afterAll(async () => {
        await casa.close();
        await peers.close();
    });

    it('passes the conformance suite', async () => {
        const { bridge, socket } = await connect(casa, token);
        const results = await runConformance(bridge, peers.target, { soakSeconds: 2 });
        const failed = results.filter((result) => !result.ok).map((result) => `${result.name}: ${result.detail}`);
        socket.close();

        expect(failed).toEqual([]);
        expect(results.length).toBeGreaterThan(15);
    }, 60_000);

    it('refuses a browser that is not paired, and a page of another site', async () => {
        expect(await refusal(openSocket(casa, undefined))).toBe(401);
        expect(await refusal(openSocket(casa, 'x'.repeat(43)))).toBe(401);
        expect(await refusal(openSocket(casa, token, 'https://evil.example'))).toBe(403);
    });

    it('keeps each browser\'s storage apart', async () => {
        const other = await casa.pairBrowser('Other');
        const first = await connect(casa, token);
        const second = await connect(casa, other);
        await first.bridge.storage.write('dashboard.json', new TextEncoder().encode('{"mine":true}'));

        expect(await second.bridge.storage.read('dashboard.json')).toBeNull();
        expect(await first.bridge.storage.list('')).toEqual(['dashboard.json']);
        expect((await second.bridge.device.info()).model).toBe('Other');
        first.socket.close();
        second.socket.close();
    });

    it('lists the browser as online while a page is open, with what each page shows (hub-usability.md HB-18)', async () => {
        const tablet = await casa.pairBrowser('Tablet');
        const first = await connect(casa, tablet);
        const second = await connect(casa, tablet);
        const listed = async () : Promise<{ online?: boolean; showing?: string[] } | undefined> => {
            const answer = JSON.parse((await casa.request('/api/clients', { token })).body) as { clients: { name: string; online?: boolean; showing?: string[] }[] };

            return answer.clients.find((client) => client.name === 'Tablet');
        };

        first.socket.send(JSON.stringify({ type: 'showing', dashboard: 'Kitchen' }));
        second.socket.send(JSON.stringify({ type: 'showing', dashboard: 'Hall' }));
        await vi.waitFor(async () => expect(await listed()).toMatchObject({ online: true, showing: ['Kitchen', 'Hall'] }));

        first.socket.close();
        await first.closed;
        await vi.waitFor(async () => expect(await listed()).toMatchObject({ online: true, showing: ['Hall'] }));

        second.socket.send(JSON.stringify({ type: 'showing' }));
        await vi.waitFor(async () => expect(await listed()).toMatchObject({ online: true, showing: [] }));

        second.socket.close();
        await second.closed;
        await vi.waitFor(async () => expect(await listed()).toMatchObject({ online: false, showing: [] }));
    });

    it('tells an open page when one of the hub\'s dashboards is saved (hub-usability.md HB-4)', async () => {
        const { socket } = await connect(casa, token);
        const told = new Promise<string>((resolve) => socket.on('message', (data, isBinary) => {
            if (!isBinary) {
                resolve(String(data));
            }
        }));
        const text = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] })}\n`;
        const made = await casa.request('/api/dashboards/Told', { method: 'PUT', text, headers: { 'If-None-Match': '*' }, token, origin: casa.origin });
        const { version } = JSON.parse(made.body) as { version: string };

        expect(JSON.parse(await told)).toEqual({ type: 'changed', dashboard: 'Told', version, id: expect.stringMatching(/^[0-9a-f]{16}$/) });
        socket.close();
    });

    it('closes the connection of a page that sends another text', async () => {
        const { socket, closed } = await connect(casa, token);

        socket.send('hello');
        expect(await closed).toBe(1003);
    });

    it('disconnects a browser that is revoked, and fails what it had open', async () => {
        const doomed = await casa.pairBrowser('Doomed');
        const { bridge, closed } = await connect(casa, doomed);
        const channel = await bridge.net.tcp.open(peers.target.tcp.host, peers.target.tcp.port);
        const channelClosed = new Promise<string | undefined>((resolve) => channel.onClose(resolve));

        await casa.pairing.revoke((await casa.pairing.clients()).find((client) => client.name === 'Doomed')!.id);
        expect(await closed).toBe(4401);
        expect(await channelClosed).toContain('connection to the host lost');
    }, 10_000);
});

describe('bridge module: network policy', () => {
    let casa: TestService;

    afterAll(async () => {
        await casa.close();
    });

    it('keeps the bridge away from the machine itself by default', async () => {
        casa = await startTestService();
        const { bridge, socket } = await connect(casa, await casa.pairBrowser());

        await expect(bridge.net.tcp.open('127.0.0.1', casa.port)).rejects.toThrow('address not allowed: 127.0.0.1');
        await expect(bridge.net.http.request({ method: 'GET', url: `http://localhost:${casa.port}/` })).rejects.toThrow('address not allowed: localhost');
        socket.close();
    });
});

describe('bridge module: settings (casa-server CS-2)', () => {
    it('is on unless switched off', async () => {
        expect(readBridgeConfig({}).enabled).toBe(true);
        expect(readBridgeConfig({ CASA_BRIDGE: 'off' }).enabled).toBe(false);
        expect(() => readBridgeConfig({ CASA_BRIDGE: 'no' })).toThrow('CASA_BRIDGE');
    });

    it('is in what tilez-hub says it offers (GET /api/server, CS-3)', async () => {
        const casa = await startTestService();
        const answer = await casa.request('/api/server');

        expect(JSON.parse(answer.body)).toEqual({ kind: 'tilez-hub', version: 'test', offers: ['dashboards', 'admin', 'bridge', 'presence'], signIn: ['code'] });
        await casa.close();
    });
});

describe('bridge module: switched off', () => {
    it('has no /bridge', async () => {
        const casa = await startTestService({ env: { CASA_BRIDGE: 'off' } });
        const token = await casa.pairBrowser();

        expect(await refusal(openSocket(casa, token))).toBe(404);
        await casa.close();
    });
});

describe('what a page says it shows', () => {
    it('is one of the hub\'s dashboards, or none of them', () => {
        expect(showingOf('{"type":"showing","dashboard":"Kitchen"}')).toEqual({ dashboard: 'Kitchen' });
        expect(showingOf('{"type":"showing"}')).toEqual({});
    });

    it('is nothing else', () => {
        for (const text of ['hello', 'null', '5', '[]', '{"dashboard":"Kitchen"}', '{"type":"showing","dashboard":"../x"}', '{"type":"showing","away":true}', `{"type":"showing","dashboard":"${'x'.repeat(2000)}"}`]) {
            expect(showingOf(text)).toBeNull();
        }
    });
});

describe('the browser\'s system for device.info', () => {
    it('is read from the User-Agent', async () => {
        expect(browserSystem('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0')).toBe('Windows NT 10.0');
        expect(browserSystem('Mozilla/5.0 (Linux; Android 14; SM-X210) AppleWebKit/537.36')).toBe('Android 14');
        expect(browserSystem('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15')).toBe('CPU OS 18_0 like Mac OS X');
        expect(browserSystem(undefined)).toBe('unknown');
    });
});

describe('the copies browsers kept of the hub\'s dashboards (hub-usability.md HB-8)', () => {
    it('are removed, with their credentials; those of a web address\'s dashboard, and the sources, stay', async () => {
        const casa = await startTestService();

        await casa.pairBrowser('Tablet');

        const tablet = (await casa.pairing.clients()).find((client) => client.name === 'Tablet');
        const storage = path.join(casa.pairing.clientDir(tablet?.id ?? ''), 'storage');
        const put = async (folder: string, source: unknown) : Promise<void> => {
            await mkdir(path.join(storage, folder), { recursive: true });
            await writeFile(path.join(storage, folder, 'dashboard.json'), '{"connections":{"hue":{"key":"secret"}}}');
            await writeFile(path.join(storage, folder, 'dashboard-source.json'), JSON.stringify(source));
        };

        await put('', { kind: 'casa', name: 'Kitchen' });
        await put(path.join('tabs', 'hall'), { kind: 'casa', name: 'Hall' });
        await put(path.join('tabs', 'web'), { kind: 'url', url: 'https://casa.example/d.json' });

        expect(await removeBrowserCopies(casa.pairing)).toBe(2);
        expect(existsSync(path.join(storage, 'dashboard.json'))).toBe(false);
        expect(existsSync(path.join(storage, 'tabs', 'hall', 'dashboard.json'))).toBe(false);
        expect(existsSync(path.join(storage, 'tabs', 'web', 'dashboard.json'))).toBe(true);
        expect(existsSync(path.join(storage, 'dashboard-source.json'))).toBe(true);
        expect(await removeBrowserCopies(casa.pairing)).toBe(0);
        await casa.close();
    });
});

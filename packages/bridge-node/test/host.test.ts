import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBridgeClient, readAllBytes, type Bridge, type BrowsedService, type FrameTransport, type HttpTls } from '@tilez/bridge';
import { DEVICE_CA, DEVICE_CERT, DEVICE_KEY, DEVICE_NAME } from '../src/conformance_tls.ts';
import { createNodeBridgeHost, type NodeBridgeHost, type NodeBridgeHostOptions } from '../src/host.ts';
import packet from 'dns-packet';
import { answersFor, createServiceCollector, encodeQuestion, lanAddresses, mdnsHostName, serviceRecords, wantsUnicastAnswer } from '../src/mdns.ts';

// The app's bridge client wired to the Node host in one process, as the Electron shell and the
// companion server wire them across IPC or a socket.
function connect(options: NodeBridgeHostOptions = {}) : { bridge: Bridge; host: NodeBridgeHost; logged: string[] } {
    const logged: string[] = [];
    let toApp: (frame: Uint8Array) => void = () => {};
    const host = createNodeBridgeHost((frame) => setImmediate(() => toApp(frame)), { log: (message) => logged.push(message), ...options });
    const transport: FrameTransport = {
        post: (frame) => setImmediate(() => host.receive(frame)),
        onFrame(listener) {
            toApp = listener;

            return () => {};
        },
    };

    return { bridge: createBridgeClient(transport), host, logged };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('node bridge host: net.http', () => {
    let server: http.Server;
    let base: string;
    let hold: http.ServerResponse | undefined;

    beforeEach(async () => {
        server = http.createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => chunks.push(chunk));
            request.on('end', () => {
                const url = request.url ?? '/';
                if (url === '/echo') {
                    response.writeHead(201, { 'Content-Type': 'application/json', 'X-Test': 'yes' });
                    response.end(
                        JSON.stringify({
                            method: request.method,
                            authorization: request.headers.authorization,
                            body: Buffer.concat(chunks).toString('utf8'),
                        }),
                    );
                } else if (url === '/cookies') {
                    response.writeHead(200, { 'Set-Cookie': ['gmid=a; Path=/; Expires=Fri, 23 Oct 2027 10:00:00 GMT', 'ucid=b; Path=/'] });
                    response.end();
                } else if (url === '/redirect') {
                    response.writeHead(302, { Location: '/echo' });
                    response.end();
                } else if (url === '/redirect-app') {
                    response.writeHead(302, { Location: 'casa-test://login?code=abc' });
                    response.end();
                } else if (url === '/redirect-away') {
                    response.writeHead(302, { Location: 'http://[::1]:8099/echo' });
                    response.end();
                } else if (url === '/large') {
                    response.writeHead(200);
                    response.end(Buffer.alloc(300_000, 7));
                } else if (url === '/stall') {
                    response.writeHead(200);
                    response.write('partial');
                    hold = response;
                } else {
                    response.writeHead(404);
                    response.end('not found');
                }
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    });

    afterEach(async () => {
        hold?.destroy();
        hold = undefined;
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('sends method, headers and body, and returns status, headers and body', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({
            method: 'PUT',
            url: `${base}/echo`,
            headers: { Authorization: 'Basic abc' },
            body: new TextEncoder().encode('<setpoint>20</setpoint>'),
        });

        expect(response.status).toBe(201);
        expect(response.headers['x-test']).toBe('yes');
        expect(JSON.parse(text(await readAllBytes(response.body)))).toEqual({
            method: 'PUT',
            authorization: 'Basic abc',
            body: '<setpoint>20</setpoint>',
        });
    });

    it('passes every Set-Cookie, joined as one header', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/cookies` });
        await readAllBytes(response.body);

        expect(response.headers['set-cookie']).toBe('gmid=a; Path=/; Expires=Fri, 23 Oct 2027 10:00:00 GMT, ucid=b; Path=/');
    });

    it('returns error statuses as responses, not failures', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/missing` });

        expect(response.status).toBe(404);
        expect(text(await readAllBytes(response.body))).toBe('not found');
    });

    it('follows redirects', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/redirect` });

        expect(response.status).toBe(201);
        await readAllBytes(response.body);
    });

    it('gives a redirect back, also to an app scheme, when it is not to be followed', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/redirect-app`, redirect: 'manual' });

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe('casa-test://login?code=abc');
        await readAllBytes(response.body);
    });

    it('fails a redirect to an app scheme that is to be followed', async () => {
        const { bridge } = connect();

        await expect(bridge.net.http.request({ method: 'GET', url: `${base}/redirect-app` })).rejects.toThrow();
    });

    it('delivers a body of several chunks intact', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/large` });
        const body = await readAllBytes(response.body);

        expect(body.length).toBe(300_000);
        expect(body.every((byte) => byte === 7)).toBe(true);
    });

    it('fails the request when nothing listens', async () => {
        const { bridge } = connect();
        const closed = net.createServer();
        await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
        const port = (closed.address() as net.AddressInfo).port;
        await new Promise<void>((resolve) => closed.close(() => resolve()));

        await expect(bridge.net.http.request({ method: 'GET', url: `http://127.0.0.1:${port}/` })).rejects.toThrow(/ECONNREFUSED/);
    });

    it('cuts off a body that exceeds the timeout', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/stall`, timeoutMs: 200 });

        await expect(readAllBytes(response.body)).rejects.toThrow('timed out after 200 ms');
    });

    it('cancels the request when the reader stops early', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/stall` });
        for await (const chunk of response.body) {
            expect(text(chunk)).toBe('partial');
            break;
        }

        const serverSaw = await new Promise<string>((resolve) => hold?.on('close', () => resolve('closed')));
        expect(serverSaw).toBe('closed');
    });

    it('cancels the request at once when the reader stops while it waits for a piece', async () => {
        const { bridge } = connect();
        const response = await bridge.net.http.request({ method: 'GET', url: `${base}/stall` });
        const pieces = response.body[Symbol.asyncIterator]();
        expect(text((await pieces.next()).value as Uint8Array)).toBe('partial');

        // Nothing more comes: the next piece is awaited when the reader stops (an event stream's driver closing it).
        const waiting = pieces.next();
        const serverSaw = new Promise<string>((resolve) => hold?.on('close', () => resolve('closed')));
        await pieces.return?.();

        expect(await waiting).toEqual({ done: true, value: undefined });
        expect(await serverSaw).toBe('closed');
    });

    it('connects only to allowed addresses, redirects and names included', async () => {
        const { bridge } = connect({ allowAddress: (address) => address === '127.0.0.1' });

        const allowed = await bridge.net.http.request({ method: 'GET', url: `${base}/redirect` });
        expect(allowed.status).toBe(201);
        await readAllBytes(allowed.body);
        await expect(bridge.net.http.request({ method: 'GET', url: `${base}/redirect-away` })).rejects.toThrow('address not allowed: ::1');
        await expect(bridge.net.http.request({ method: 'GET', url: 'http://10.0.0.1:8099/' })).rejects.toThrow('address not allowed: 10.0.0.1');
        await expect(bridge.net.ws.open('ws://[::1]:8099/')).rejects.toThrow();

        const { bridge: strict } = connect({ allowAddress: () => false });
        await expect(strict.net.http.request({ method: 'GET', url: base.replace('127.0.0.1', 'localhost') })).rejects.toThrow('address not allowed: localhost');
    });

    it('refuses invalid requests', async () => {
        const { bridge } = connect();

        await expect(bridge.net.http.request({ method: 'GET', url: 'file:///etc/passwd' })).rejects.toThrow('invalid open request: http: the url is not an http:// or https:// address');
        await expect(bridge.net.http.request({ method: 'G E T', url: `${base}/echo` })).rejects.toThrow('invalid open request: http: the method is not a word of letters');
        // What the URL standard accepts is accepted, as in the browser.
        const loose = await bridge.net.http.request({ method: 'GET', url: `${base.replace('http://', 'HTTP:/')}/echo` });
        expect(loose.status).toBe(201);
        await readAllBytes(loose.body);
    });
});

// The conformance suite has the cases every host must pass; these are the Node host's own.
describe('node bridge host: net.http with its own trust', () => {
    let server: https.Server;
    let base: string;

    beforeEach(async () => {
        server = https.createServer({ key: DEVICE_KEY, cert: DEVICE_CERT }, (_request, response) => response.end('ok'));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        base = `https://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('reuses a connection for the same trust', async () => {
        let connections = 0;
        server.on('secureConnection', () => connections++);
        const { bridge } = connect();
        for (let i = 0; i < 3; i++) {
            const response = await bridge.net.http.request({ method: 'GET', url: `${base}/`, tls: { ca: [DEVICE_CA], serverName: DEVICE_NAME } });
            expect(text(await readAllBytes(response.body))).toBe('ok');
        }

        expect(connections).toBe(1);
    });

    it('still connects only to allowed addresses', async () => {
        const { bridge } = connect({ allowAddress: () => false });

        await expect(bridge.net.http.request({ method: 'GET', url: `${base}/`, tls: { ca: [DEVICE_CA], serverName: DEVICE_NAME } })).rejects.toThrow('address not allowed: 127.0.0.1');
    });

    it('refuses a tls that is not well formed', async () => {
        const { bridge } = connect();
        const request = (tls: unknown) => bridge.net.http.request({ method: 'GET', url: `${base}/`, tls: tls as HttpTls });

        await expect(request({ ca: [] })).rejects.toThrow('bridge: tls.ca names no authority');
        await expect(request({ ca: ['not a certificate'] })).rejects.toThrow('invalid open request: http: tls.ca is not 1 to 8 PEM certificates');
        await expect(request({ ca: [DEVICE_CA], serverName: 'a b' })).rejects.toThrow('invalid open request: http: tls.serverName is not a host name');
        await expect(request({ ca: [DEVICE_CA], serverName: DEVICE_NAME, anyName: true })).rejects.toThrow('invalid open request: http: tls has both serverName and anyName');
        await expect(bridge.net.http.request({ method: 'GET', url: 'http://127.0.0.1:1/', tls: { ca: [DEVICE_CA] } })).rejects.toThrow('bridge: tls is for https: requests only');
    });
});

describe('node bridge host: net.tcp', () => {
    it('echoes through a socket and reports the close', async () => {
        const echo = net.createServer((socket) => socket.pipe(socket));
        await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
        const port = (echo.address() as net.AddressInfo).port;

        const { bridge } = connect();
        const channel = await bridge.net.tcp.open('127.0.0.1', port);
        const received = new Promise<string>((resolve) => channel.onData((data) => resolve(text(data))));
        await channel.send(new TextEncoder().encode('hello'));
        expect(await received).toBe('hello');

        await channel.close();
        await new Promise<void>((resolve) => echo.close(() => resolve()));
    });

    it('connects only to allowed addresses', async () => {
        const echo = net.createServer((socket) => socket.pipe(socket));
        await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
        const port = (echo.address() as net.AddressInfo).port;

        const { bridge } = connect({ allowAddress: (address) => address !== '127.0.0.1' && address !== '::1' });
        await expect(bridge.net.tcp.open('127.0.0.1', port)).rejects.toThrow('address not allowed: 127.0.0.1');
        await expect(bridge.net.tcp.open('localhost', port)).rejects.toThrow('address not allowed: localhost');

        await new Promise<void>((resolve) => echo.close(() => resolve()));
    });

    it('closes every channel without reporting when the page goes away', async () => {
        let accept: (socket: net.Socket) => void = () => {};
        const accepted = new Promise<net.Socket>((resolve) => {
            accept = resolve;
        });
        const peer = net.createServer((socket) => accept(socket));
        await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
        const port = (peer.address() as net.AddressInfo).port;

        const { bridge, host } = connect();
        await bridge.net.tcp.open('127.0.0.1', port);
        const socket = await accepted;
        const peerClosed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
        host.closeAll();
        await peerClosed;

        await new Promise<void>((resolve) => peer.close(() => resolve()));
    });
});

describe('node bridge host: device.keepAwake', () => {
    it('passes the request to the shell, and refuses it where there is no screen', async () => {
        const asked: boolean[] = [];
        const { bridge, host } = connect({ keepAwake: (enabled) => asked.push(enabled) });
        await bridge.device.keepAwake(true);
        await bridge.device.keepAwake(false);
        expect(asked).toEqual([true, false]);
        host.closeAll();

        const server = connect();
        await expect(server.bridge.device.keepAwake(true)).rejects.toThrow('keeping the screen on is not available in this host');
        server.host.closeAll();
    });
});

describe('node bridge host: net.browse', () => {
    it('passes a service type and its time limit to the browser, and answers what it found', async () => {
        const asked: string[] = [];
        const found: BrowsedService[] = [{ name: 'p1meter-4B5C6D', host: 'p1meter-4B5C6D.local', port: 80, addresses: ['192.168.1.98'], txt: { product_type: 'HWE-P1' } }];
        const { bridge, host } = connect({
            browse: async (type, timeoutMs) => {
                asked.push(`${type} ${timeoutMs}`);

                return type === '_hwenergy._tcp' ? found : [];
            },
        });

        expect(await bridge.net.browse('_hwenergy._tcp')).toEqual(found);
        expect(await bridge.net.browse('_casa._tcp', { timeoutMs: 60_000 })).toEqual([]);
        // Not a service type: the host drops the request as invalid.
        await expect(bridge.net.browse('hwenergy')).rejects.toThrow('invalid request');
        expect(asked).toEqual(['_hwenergy._tcp 3000', '_casa._tcp 10000']);
        host.closeAll();
    });
});

describe('mDNS browsing on Node', () => {
    it('uses the LAN adapters, not loopback or link-local ones', () => {
        const entry = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null });
        expect(lanAddresses({ lo: [entry('127.0.0.1', true)], wifi: [entry('169.254.128.47')], ethernet: [entry('192.168.1.100')], wsl: [entry('172.27.240.1')] })).toEqual(['192.168.1.100', '172.27.240.1']);
    });

    it('asks with or without the unicast-response bit, and reads it back', () => {
        const qu = encodeQuestion('_casa._tcp.local', 'PTR', true);
        const qm = encodeQuestion('_casa._tcp.local', 'PTR', false);
        expect(qu.readUInt16BE(qu.length - 2)).toBe(0x8001);
        expect(qm.readUInt16BE(qm.length - 2)).toBe(0x0001);
        expect(wantsUnicastAnswer(packet.decode(qu).questions![0]!)).toBe(true);
        expect(wantsUnicastAnswer(packet.decode(qm).questions![0]!)).toBe(false);
    });

    it('names the machine under .local by its first label', () => {
        expect(mdnsHostName('homehub')).toBe('homehub.local');
        expect(mdnsHostName('Mac.lan')).toBe('mac.local');
        expect(mdnsHostName('PI_SPEEDY')).toBe('pi-speedy.local');
    });

    it('announces one adapter\'s address under the mDNS host name, and answers a browse with all a client needs', () => {
        const records = serviceRecords('_casa._tcp', 'homehub', 'homehub.local', 8080, { url: 'https://casa.example.com/', pairing: 'open' }, '192.168.1.11');
        expect(records.filter((record) => record.type === 'A')).toEqual([expect.objectContaining({ name: 'homehub.local', data: '192.168.1.11' })]);

        const browse = answersFor({ name: '_casa._tcp.local', type: 'PTR' }, records);
        expect(browse.answers.map((record) => record.type)).toEqual(['PTR']);
        expect(browse.additionals.map((record) => record.type)).toEqual(['SRV', 'TXT', 'A']);
        expect(answersFor({ name: 'homehub.local', type: 'A' }, records).answers).toHaveLength(1);
        expect(answersFor({ name: '_hwenergy._tcp.local', type: 'PTR' }, records).answers).toEqual([]);
    });

    it('puts services together from records that come in several answers, from a relay too', () => {
        const collector = createServiceCollector('_hwenergy._tcp');
        // The gateway's answer to a QM question: an address only.
        collector.add({ type: 'response', answers: [{ name: 'p1meter-4B5C6D.local', type: 'A', data: '192.168.1.98' }] });
        expect(collector.services()).toEqual([]);
        // Then the full answer to a QU or legacy question.
        collector.add({
            type: 'response',
            answers: [{ name: '_hwenergy._tcp.local', type: 'PTR', data: 'p1meter-4B5C6D._hwenergy._tcp.local' }],
            additionals: [
                { name: 'p1meter-4B5C6D._hwenergy._tcp.local', type: 'SRV', data: { port: 80, target: 'p1meter-4B5C6D.local' } },
                { name: 'p1meter-4B5C6D._hwenergy._tcp.local', type: 'TXT', data: [Buffer.from('product_type=HWE-P1'), Buffer.from('api_enabled=1')] },
                { name: 'p1meter-4B5C6D.local', type: 'AAAA', data: 'fe80::5e2f:afff:fe4b:5c6d' },
            ],
        });
        expect(collector.services()).toEqual([
            { name: 'p1meter-4B5C6D', host: 'p1meter-4B5C6D.local', port: 80, addresses: ['192.168.1.98', 'fe80::5e2f:afff:fe4b:5c6d'], txt: { product_type: 'HWE-P1', api_enabled: '1' } },
        ]);

        // An instance seen without its SRV record is asked about again.
        const casa = createServiceCollector('_casa._tcp');
        casa.add({ type: 'response', answers: [{ name: '_casa._tcp.local', type: 'PTR', data: 'homehub._casa._tcp.local' }] });
        expect(casa.unresolved()).toEqual(['homehub._casa._tcp.local']);
        expect(casa.services()).toEqual([]);
    });
});

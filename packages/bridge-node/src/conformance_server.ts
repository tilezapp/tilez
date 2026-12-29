import { Buffer } from 'node:buffer';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import type { ConformanceTarget } from '@tilez/bridge';
import { DEVICE_CA, DEVICE_CERT, DEVICE_KEY, DEVICE_NAME, OTHER_CA } from './conformance_tls.ts';

export { DEVICE_CA, DEVICE_CERT, DEVICE_KEY, DEVICE_NAME, OTHER_CA };

// The peers of the bridge conformance suite (packages/bridge/src/conformance.ts): an HTTP server
// with the routes the suite asks for, a WebSocket echo on the same port, the same routes over HTTPS
// with a device's own certificate (conformance_tls.ts), and a TCP echo. Used by
// the unit tests in-process and by scripts/conformance-server.mjs for the shells.

export interface ConformanceServer {
    /** What the suite needs to know, with `host` as the shells must address this machine. */
    target: ConformanceTarget;
    close() : Promise<void>;
}

/** A pattern the suite can check without holding the whole body: byte i is i % 251. */
export function patternBytes(length: number) : Buffer {
    const bytes = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i++) {
        bytes[i] = i % 251;
    }

    return bytes;
}

async function freePort(host: string) : Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));

    return port;
}

function handle(request: http.IncomingMessage, response: http.ServerResponse, body: Buffer, held: Set<http.ServerResponse>) : void {
    const url = new URL(request.url ?? '/', 'http://conformance');
    switch (url.pathname) {
        case '/echo':
            response.writeHead(200, { 'Content-Type': 'application/json', 'X-Conformance': 'yes' });
            response.end(
                JSON.stringify({
                    method: request.method,
                    headers: request.headers,
                    body: body.toString('base64'),
                }),
            );
            return;
        case '/cookies':
            response.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': ['one=1; Path=/; Expires=Fri, 23 Oct 2027 10:00:00 GMT', 'two=2; Path=/'] });
            response.end('cookies');
            return;
        case '/redirect':
            response.writeHead(302, { Location: '/echo' });
            response.end();
            return;
        case '/redirect-app':
            response.writeHead(302, { Location: 'casa-test://login?code=abc' });
            response.end();
            return;
        case '/status':
            response.writeHead(Number(url.searchParams.get('code') ?? 500), { 'Content-Type': 'text/plain' });
            response.end(`status ${url.searchParams.get('code')}`);
            return;
        case '/bytes':
            response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            response.end(patternBytes(Number(url.searchParams.get('length') ?? 0)));
            return;
        case '/module.js':
            // For the driver sandbox check: a module that loads if a driver Worker may load it.
            response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' });
            response.end("export default 'loaded';\n");
            return;
        case '/stall':
            // Sends a head and the first kilobyte, then nothing until the client gives up.
            response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            response.write(patternBytes(1024));
            held.add(response);
            response.on('close', () => held.delete(response));
            return;
        default:
            response.writeHead(404);
            response.end('not found');
    }
}

/** Starts the peers on `bindHost`; `advertisedHost` is how the shells reach this machine. */
export async function startConformanceServer(bindHost = '127.0.0.1', advertisedHost = bindHost) : Promise<ConformanceServer> {
    const held = new Set<http.ServerResponse>();
    const server = http.createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => handle(request, response, Buffer.concat(chunks), held));
    });

    const secure = https.createServer({ key: DEVICE_KEY, cert: DEVICE_CERT }, (request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => handle(request, response, Buffer.concat(chunks), held));
    });
    secure.on('tlsClientError', () => {
        // A client that refuses the certificate, as the suite asks some to; nothing to do.
    });

    const sockets = new WebSocketServer({
        server,
        path: '/ws',
        // Chooses `casa.test` when the client offers it.
        handleProtocols: (protocols) => (protocols.has('casa.test') ? 'casa.test' : false),
    });
    sockets.on('connection', (socket) => {
        socket.on('message', (data, isBinary) => {
            const text = isBinary ? undefined : data.toString();
            if (text === 'close-me') {
                socket.close(4000, 'asked to close');

                return;
            }
            socket.send(data, { binary: isBinary });
        });
    });

    const echoSockets = new Set<net.Socket>();
    const echo = net.createServer((socket) => {
        echoSockets.add(socket);
        socket.on('close', () => echoSockets.delete(socket));
        socket.on('error', () => {
            // A client that goes away mid-soak; nothing to do.
        });
        socket.pipe(socket);
    });

    await new Promise<void>((resolve) => server.listen(0, bindHost, resolve));
    await new Promise<void>((resolve) => echo.listen(0, bindHost, resolve));
    await new Promise<void>((resolve) => secure.listen(0, bindHost, resolve));
    const httpPort = (server.address() as net.AddressInfo).port;
    const httpsPort = (secure.address() as net.AddressInfo).port;
    const tcpPort = (echo.address() as net.AddressInfo).port;
    const refusedPort = await freePort(bindHost);

    return {
        target: {
            httpBase: `http://${advertisedHost}:${httpPort}`,
            wsUrl: `ws://${advertisedHost}:${httpPort}/ws`,
            https: { base: `https://${advertisedHost}:${httpsPort}`, ca: DEVICE_CA, otherCa: OTHER_CA, serverName: DEVICE_NAME },
            tcp: { host: advertisedHost, port: tcpPort },
            refusedPort,
        },
        async close() {
            for (const response of held) {
                response.destroy();
            }
            for (const client of sockets.clients) {
                client.terminate();
            }
            for (const socket of echoSockets) {
                socket.destroy();
            }
            sockets.close();
            server.closeAllConnections();
            secure.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await new Promise<void>((resolve) => secure.close(() => resolve()));
            await new Promise<void>((resolve) => echo.close(() => resolve()));
        },
    };
}

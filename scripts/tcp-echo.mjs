// TCP echo server for the bridge tests: every byte received is sent straight back.
// Usage: node scripts/tcp-echo.mjs [--port 7007] [--lan]
//   --lan  listen on all interfaces, so tablets and phones on the network can reach it.
//          Default is loopback only (enough for Electron and, via 10.0.2.2, the Android emulator).
import { createServer } from 'node:net';

const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 7007;
const host = args.includes('--lan') ? '0.0.0.0' : '127.0.0.1';

const server = createServer((socket) => {
  const peer = `${socket.remoteAddress}:${socket.remotePort}`;
  let bytes = 0;
  socket.setNoDelay(true);
  socket.on('data', (chunk) => {
    bytes += chunk.length;
  });
  socket.pipe(socket); // pipe handles back-pressure
  socket.on('error', (error) => console.log(`${peer} error: ${error.message}`));
  socket.on('close', () => console.log(`${peer} closed after ${bytes} bytes`));
  console.log(`${peer} connected`);
});

server.on('error', (error) => {
  console.error(`tcp-echo: ${error.message}`);
  process.exit(1);
});
server.listen(port, host, () => console.log(`tcp-echo listening on ${host}:${port}`));

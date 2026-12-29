// A stand-in camera for a check of a video tile: an RTSP server on 127.0.0.1 that replays a
// session of packages/video/test/fixtures (a test pattern; interleaved RTP over the RTSP connection) in a
// loop, at the pace of its RTP timestamps, with sequence numbers and timestamps carried on across
// loops: c1-h264 (H.264, 1024x576) unless --fixture names another, or --file gives the path of one
// (without its .json or .rtsp.bin). A tile plays it at rtsp://127.0.0.1:<port>/stream; with
// --host 0.0.0.0, a phone on the home network plays it at this machine's address.
//
// Usage: node scripts/browser-check/rtsp_replay.mjs [--port 8554] [--host 127.0.0.1] [--fixture c1-h264 | --file <path>]
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const option = (name) => {
    const at = process.argv.indexOf(name);

    return at >= 0 ? process.argv[at + 1] : undefined;
};
const FIXTURE = option('--file') ?? fileURLToPath(new URL(`../../packages/video/test/fixtures/${option('--fixture') ?? 'c1-h264'}`, import.meta.url));
const PORT = Number(option('--port') ?? 8554);
const HOST = option('--host') ?? '127.0.0.1';
const meta = JSON.parse(readFileSync(`${FIXTURE}.json`, 'utf8'));
const bytes = readFileSync(`${FIXTURE}.rtsp.bin`);
const packets = [];

for (let at = 0; at < bytes.length;) {
    const channel = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);

    if (channel === meta.rtpChannel) {
        packets.push(Buffer.from(bytes.subarray(at + 4, at + 4 + length)));
    }

    at += 4 + length;
}

const timestampOf = (packet) => packet.readUInt32BE(4);
const firstTs = timestampOf(packets[0]);
const lastTs = timestampOf(packets.at(-1));
const span = (lastTs - firstTs + 3000) >>> 0;
// The video track's control, which its SETUP names; the client sets up nothing else.
const videoControl = /m=video[\s\S]*?a=control:(\S+)/.exec(meta.sdp)?.[1] ?? 'trackID=2';
console.log(`replay: ${packets.length} RTP packets, ${(span / 90000).toFixed(2)} s a loop`);

net.createServer((socket) => {
    let buffered = '';
    let channel = 0;
    let timer;

    const reply = (cseq, extra = '', body = '') => {
        socket.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\n${extra}${body ? `Content-Length: ${Buffer.byteLength(body)}\r\n` : ''}\r\n${body}`);
    };

    const play = () => {
        let index = 0;
        let loop = 0;
        let seq = 0;
        const started = Date.now();

        const next = () => {
            if (socket.destroyed) {
                return;
            }

            const packet = Buffer.from(packets[index]);
            const ts = (timestampOf(packets[index]) - firstTs + loop * span) >>> 0;

            packet.writeUInt16BE(seq & 0xffff, 2);
            packet.writeUInt32BE(ts, 4);
            seq++;

            const header = Buffer.from([0x24, channel, (packet.length >> 8) & 0xff, packet.length & 0xff]);

            socket.write(Buffer.concat([header, packet]));
            index++;

            if (index === packets.length) {
                index = 0;
                loop++;
            }

            const nextTs = (timestampOf(packets[index]) - firstTs + loop * span) >>> 0;
            const due = started + nextTs / 90;

            timer = setTimeout(next, Math.max(0, due - Date.now()));
        };

        next();
    };

    socket.on('data', (data) => {
        buffered += data.toString('latin1');

        for (let end = buffered.indexOf('\r\n\r\n'); end >= 0; end = buffered.indexOf('\r\n\r\n')) {
            const head = buffered.slice(0, end);
            buffered = buffered.slice(end + 4);

            const [requestLine, ...lines] = head.split('\r\n');
            const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(':')).trim().toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
            const method = requestLine.split(' ')[0];
            const url = requestLine.split(' ')[1];
            const cseq = headers.cseq;

            if (method === 'OPTIONS') {
                reply(cseq, 'Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n');
            } else if (method === 'DESCRIBE') {
                reply(cseq, `Content-Type: application/sdp\r\nContent-Base: ${url.endsWith('/') ? url : `${url}/`}\r\n`, meta.sdp);
            } else if (method === 'SETUP') {
                const transport = headers.transport ?? 'RTP/AVP/TCP;unicast;interleaved=0-1';
                const interleaved = /interleaved=(\d+)/.exec(transport);

                if (url.endsWith(videoControl)) {
                    channel = interleaved ? Number(interleaved[1]) : 0;
                }

                reply(cseq, `Transport: ${transport}\r\nSession: 12345678\r\n`);
            } else if (method === 'PLAY') {
                reply(cseq, 'Session: 12345678\r\nRange: npt=0.000-\r\n');
                play();
            } else if (method === 'TEARDOWN') {
                reply(cseq, 'Session: 12345678\r\n');
                socket.end();
            } else {
                reply(cseq);
            }
        }
    });

    socket.on('close', () => clearTimeout(timer));
    socket.on('error', () => clearTimeout(timer));
}).listen(PORT, HOST, () => console.log(`replay: rtsp://${HOST}:${PORT}/stream`));

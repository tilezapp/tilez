import type { TcpChannel } from '@tilez/bridge';
import { concatBytes, utf8Decode, utf8Encode } from '@tilez/util';

// A scripted camera on the other end of a `TcpChannel`, for the unit tests.

export const SDP = [
    'v=0',
    'a=control:*',
    'm=audio 0 RTP/AVP 96',
    'a=rtpmap:96 opus/48000/2',
    'a=control:trackID=1',
    'm=video 0 RTP/AVP 97',
    'a=control:trackID=2',
    'a=rtpmap:97 H264/90000',
    'a=fmtp:97 packetization-mode=1',
    '',
].join('\r\n');

export interface Request {
    method: string;
    url: string;
    headers: Record<string, string>;
}

export type Reply = string | Uint8Array | null;

export interface FakeCamera {
    channel: TcpChannel;
    /** Every request the client sent, in order. */
    requests: Request[];
    /** Sends bytes to the client. */
    push(bytes: Uint8Array) : void;
    /** The connection breaks. */
    drop(reason?: string) : void;
    isClosed() : boolean;
}

/** `respond` is asked for the answer to each request; null means no answer. */
export function fakeCamera(respond: (request: Request) => Reply) : FakeCamera {
    const requests: Request[] = [];
    const dataListeners = new Set<(data: Uint8Array) => void>();
    const closeListeners = new Set<(reason?: string) => void>();
    let closed = false;

    const push = (bytes: Uint8Array) : void => {
        for (const listener of [...dataListeners]) {
            listener(bytes);
        }
    };
    const channel: TcpChannel = {
        async send(data) {
            const [startLine = '', ...lines] = utf8Decode(data).trimEnd().split('\r\n');
            const [method = '', url = ''] = startLine.split(' ');
            const headers = Object.fromEntries(lines.map((line) => line.split(/:\s*(.*)/s).slice(0, 2)));
            const request = { method, url, headers };
            requests.push(request);
            const reply = respond(request);
            if (reply === null) {
                return;
            }
            // Answered later, like a real connection.
            await Promise.resolve();
            push(typeof reply === 'string' ? utf8Encode(reply) : reply);
        },
        async close() {
            closed = true;
        },
        onData(listener) {
            dataListeners.add(listener);

            return () => dataListeners.delete(listener);
        },
        onClose(listener) {
            closeListeners.add(listener);

            return () => closeListeners.delete(listener);
        },
    };

    return {
        channel,
        requests,
        push,
        drop: (reason?: string) : void => {
            for (const listener of closeListeners) {
                listener(reason);
            }
        },
        isClosed: () => closed,
    };
}

export const ok = (request: Request, extra = '', body = '') : string =>
    `RTSP/1.0 200 OK\r\nCSeq: ${request.headers.CSeq}\r\n${extra}` +
    (body ? `Content-Length: ${utf8Encode(body).length}\r\n\r\n${body}` : '\r\n');

/** An RTP packet of the video track (payload type 97) with a two-byte payload. */
export const RTP = Uint8Array.of(0x80, 97, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0x65, 1);

/** An interleaved frame. */
export const frame = (channel: number, payload: Uint8Array) : Uint8Array =>
    concatBytes([Uint8Array.of(0x24, channel, 0, payload.length), payload]);

/** A camera that plays; `overrides` replaces the answer to single methods. */
export function playingCamera(overrides: Partial<Record<string, (request: Request) => Reply>> = {}) : FakeCamera {
    return fakeCamera((request) => {
        const override = overrides[request.method];

        return override ? override(request) : playingReply(request);
    });
}

/** What a camera that plays answers. */
export function playingReply(request: Request) : Reply {
    switch (request.method) {
        case 'OPTIONS':
            return ok(request, 'Public: DESCRIBE, SETUP, PLAY, TEARDOWN\r\n');
        case 'DESCRIBE':
            return ok(request, 'Content-Base: rtsp://cam:7447/key/\r\nContent-Type: application/sdp\r\n', SDP);
        case 'SETUP':
            return ok(request, 'Session: abc123;timeout=30\r\nTransport: RTP/AVP/TCP;unicast;interleaved=2-3\r\n');
        case 'PLAY':
            // The first packets arrive in the same chunk as the answer.
            return concatBytes([utf8Encode(ok(request)), frame(2, RTP), frame(3, Uint8Array.of(0x80, 200))]);
        default:
            return ok(request);
    }
}

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { utf8Encode } from '@tilez/util';
import { parseChallenges } from '../../src/rtsp/rtsp_auth.ts';
import { RtspClient } from '../../src/rtsp/rtsp_client.ts';
import { RTP, fakeCamera, ok, playingCamera, playingReply, type FakeCamera } from '../support/fake_camera.ts';

afterEach(() => {
    vi.useRealTimers();
});

describe('RtspClient', () => {
    it('sets up the H.264 track and plays', async () => {
        const camera = playingCamera();
        const client = new RtspClient(camera.channel, 'rtsp://cam:7447/key');
        const packets: Uint8Array[] = [];
        const all: number[] = [];
        client.onRtp((packet) => packets.push(packet));
        client.onInterleaved((channel) => all.push(channel));

        const { track } = await client.start();

        expect(track).toMatchObject({ payloadType: 97, control: 'trackID=2' });
        expect(camera.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
            'OPTIONS rtsp://cam:7447/key',
            'DESCRIBE rtsp://cam:7447/key',
            'SETUP rtsp://cam:7447/key/trackID=2',
            'PLAY rtsp://cam:7447/key/',
        ]);
        expect(camera.requests.map((request) => request.headers.CSeq)).toEqual(['1', '2', '3', '4']);
        expect(camera.requests[2]!.headers.Transport).toBe('RTP/AVP/TCP;unicast;interleaved=0-1');
        expect(camera.requests[2]!.headers.Session).toBeUndefined();
        expect(camera.requests[3]!.headers.Session).toBe('abc123');
        // The channel numbers come from the camera's answer, not from the request.
        expect(client.rtpChannel).toBe(2);
        expect(packets).toEqual([RTP]);
        expect(all).toEqual([2, 3]);
        await client.stop();
    });

    it('sends TEARDOWN and closes the connection on stop', async () => {
        const camera = playingCamera();
        const client = new RtspClient(camera.channel, 'rtsp://cam:7447/key');
        const closed = vi.fn();
        client.onClose(closed);
        await client.start();
        await client.stop();
        expect(camera.requests.at(-1)).toMatchObject({ method: 'TEARDOWN', url: 'rtsp://cam:7447/key/' });
        expect(camera.isClosed()).toBe(true);
        expect(closed).not.toHaveBeenCalled();
    });

    it('keeps the session alive at half its timeout', async () => {
        vi.useFakeTimers();
        const camera = playingCamera({
            OPTIONS: (request) => ok(request, 'Public: DESCRIBE, SETUP, PLAY, GET_PARAMETER\r\n'),
        });
        const client = new RtspClient(camera.channel, 'rtsp://cam:7447/key');
        await client.start();
        expect(camera.requests).toHaveLength(4);
        await vi.advanceTimersByTimeAsync(14_000);
        expect(camera.requests).toHaveLength(4);
        await vi.advanceTimersByTimeAsync(1000); // 15 s = half of timeout=30
        expect(camera.requests.at(-1)).toMatchObject({ method: 'GET_PARAMETER', url: 'rtsp://cam:7447/key/' });
        expect(camera.requests.at(-1)!.headers.Session).toBe('abc123');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(camera.requests).toHaveLength(6);
        await client.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(camera.requests).toHaveLength(7); // only the TEARDOWN was added
    });

    it('answers a Basic challenge with the credentials from the URL', async () => {
        const camera = playingCamera({
            OPTIONS: (request) =>
                request.headers.Authorization
                    ? ok(request)
                    : `RTSP/1.0 401 Unauthorized\r\nCSeq: ${request.headers.CSeq}\r\nWWW-Authenticate: Basic realm="cam"\r\n\r\n`,
        });
        const client = new RtspClient(camera.channel, 'rtsp://user:p%40ss@cam:7447/key');
        await client.start();
        // The credentials never appear in a request line.
        expect(camera.requests.every((request) => request.url.startsWith('rtsp://cam:7447/key'))).toBe(true);
        const expected = `Basic ${btoa('user:p@ss')}`;
        expect(camera.requests.slice(1).every((request) => request.headers.Authorization === expected)).toBe(true);
        await client.stop();
    });

    describe('Digest (as a Dahua camera asks)', () => {
        const URL = 'rtsp://admin:p%40ss@cam:554/cam/realmonitor?channel=1&subtype=0';
        const REQUEST_URL = 'rtsp://cam:554/cam/realmonitor?channel=1&subtype=0';
        const unauthorized = (cseq: string | undefined, challenge: string) : string =>
            `RTSP/1.0 401 Unauthorized\r\nCSeq: ${cseq}\r\nWWW-Authenticate: ${challenge}\r\n\r\n`;
        const md5 = (text: string) : string => createHash('md5').update(text).digest('hex');

        /** Whether a request's Authorization is right for the password `p@ss`, the nonce, and the request. */
        const isSignedIn = (request: { method: string; url: string; headers: Record<string, string> }, nonce: string) : boolean => {
            const authorization = request.headers.Authorization;
            if (!authorization?.startsWith('Digest ')) {
                return false;
            }

            const params = parseChallenges([authorization])[0]!.params;
            const ha1 = md5('admin:Login to cam:p@ss');
            const ha2 = md5(`${request.method}:${params.uri}`);

            return params.uri === request.url && params.nonce === nonce && params.response === md5(`${ha1}:${nonce}:${ha2}`);
        };

        /** A camera that asks every request for Digest (and offers Basic too), with the nonce `nonce()`. */
        const digestCamera = (nonce: () => string, stale = () => false) : FakeCamera =>
            fakeCamera((request) =>
                isSignedIn(request, nonce())
                    ? playingReply(request)
                    : unauthorized(request.headers.CSeq, `Digest realm="Login to cam", nonce="${nonce()}"${stale() ? ', stale=TRUE' : ''}, Basic realm="Login to cam"`));

        it('signs every request in with Digest, before Basic, the password from the address', async () => {
            const camera = digestCamera(() => 'n1');
            const client = new RtspClient(camera.channel, URL);
            await client.start();

            expect(camera.requests.map((request) => request.method)).toEqual(['OPTIONS', 'OPTIONS', 'DESCRIBE', 'SETUP', 'PLAY']);
            expect(camera.requests.slice(1).every((request) => isSignedIn(request, 'n1'))).toBe(true);
            expect(camera.requests[1]!.url).toBe(REQUEST_URL);
            await client.stop();
        });

        it('signs in again once when the nonce is stale', async () => {
            let nonce = 'n1';
            let isStale = false;
            const camera = digestCamera(() => nonce, () => isStale);
            const client = new RtspClient(camera.channel, URL);
            await client.optionsRequest();
            nonce = 'n2';
            isStale = true;
            await client.describe();

            expect(camera.requests.map((request) => request.method)).toEqual(['OPTIONS', 'OPTIONS', 'DESCRIBE', 'DESCRIBE']);
            expect(isSignedIn(camera.requests.at(-1)!, 'n2')).toBe(true);
        });

        it('says so when the password is wrong', async () => {
            const camera = digestCamera(() => 'n1');
            const client = new RtspClient(camera.channel, 'rtsp://admin:wrong@cam:554/cam/realmonitor');
            await expect(client.start()).rejects.toMatchObject({ status: 401, message: 'the camera refused the user name or password' });
            expect(camera.requests).toHaveLength(2);
        });

        it('says so when the address has no user and password', async () => {
            const camera = digestCamera(() => 'n1');
            const client = new RtspClient(camera.channel, 'rtsp://cam:554/cam/realmonitor');
            await expect(client.start()).rejects.toMatchObject({ status: 401, message: 'the camera asks for a user name and password, and the address has none' });
        });
    });

    it('names a sign-in it cannot answer', async () => {
        const camera = playingCamera({
            OPTIONS: (request) => `RTSP/1.0 401 Unauthorized\r\nCSeq: ${request.headers.CSeq}\r\nWWW-Authenticate: Digest realm="cam", nonce="1", algorithm=SHA-512-256\r\n\r\n`,
        });
        const client = new RtspClient(camera.channel, 'rtsp://user:pw@cam/key');
        await expect(client.start()).rejects.toMatchObject({ status: 401, message: 'the camera asks for digest sign-in, which is not supported' });
    });

    it('fails with the status of a refused request', async () => {
        const camera = playingCamera({
            DESCRIBE: (request) => `RTSP/1.0 404 Stream Not Found\r\nCSeq: ${request.headers.CSeq}\r\n\r\n`,
        });
        const client = new RtspClient(camera.channel, 'rtsp://cam/nothing');
        await expect(client.start()).rejects.toMatchObject({ status: 404, message: 'DESCRIBE failed: 404 Stream Not Found' });
    });

    describe('with an H.265 stream', () => {
        const h265Camera = () : FakeCamera =>
            playingCamera({
                DESCRIBE: (request) => ok(request, '', 'v=0\r\nm=video 0 RTP/AVP 98\r\na=control:trackID=1\r\na=rtpmap:98 H265/90000\r\n'),
            });

        it('sets up its track when the device decodes H.265', async () => {
            const camera = h265Camera();
            const client = new RtspClient(camera.channel, 'rtsp://cam/key');
            const { track } = await client.start(['h264', 'h265']);
            expect(track).toMatchObject({ codec: 'h265', payloadType: 98 });
            expect(camera.requests[2]!.url).toBe('rtsp://cam/key/trackID=1');
            await client.stop();
        });

        it('says the device cannot play it otherwise', async () => {
            const camera = h265Camera();
            const client = new RtspClient(camera.channel, 'rtsp://cam/key');
            await expect(client.start(['h264'])).rejects.toThrow('this device cannot play H.265 video');
            expect(camera.requests.map((request) => request.method)).toEqual(['OPTIONS', 'DESCRIBE']);
        });
    });

    it('fails when the stream has neither H.264 nor H.265, and names what it has', async () => {
        const camera = playingCamera({
            DESCRIBE: (request) => ok(request, '', 'v=0\r\nm=video 0 RTP/AVP 26\r\na=rtpmap:26 JPEG/90000\r\n'),
        });
        const client = new RtspClient(camera.channel, 'rtsp://cam/key');
        await expect(client.start()).rejects.toThrow('no H.264 or H.265 video track in the stream (video codecs offered: JPEG)');
    });

    it('fails when the camera refuses interleaved transport', async () => {
        const camera = playingCamera({
            SETUP: (request) => ok(request, 'Session: 1\r\nTransport: RTP/AVP;unicast;client_port=5000-5001\r\n'),
        });
        const client = new RtspClient(camera.channel, 'rtsp://cam/key');
        await expect(client.start()).rejects.toThrow(/interleaved TCP/);
    });

    it('gives up on a request that is not answered', async () => {
        vi.useFakeTimers();
        const camera = fakeCamera(() => null);
        const client = new RtspClient(camera.channel, 'rtsp://cam/key', { requestTimeoutMs: 500 });
        const result = expect(client.start()).rejects.toThrow('OPTIONS was not answered within 500 ms');
        await vi.advanceTimersByTimeAsync(500);
        await result;
    });

    it('reports a dropped connection once and fails pending requests', async () => {
        const camera = playingCamera({ PLAY: () => null });
        const client = new RtspClient(camera.channel, 'rtsp://cam/key');
        const closed = vi.fn();
        client.onClose(closed);
        const started = client.start();
        await vi.waitFor(() => expect(camera.requests.at(-1)?.method).toBe('PLAY'));
        camera.drop('ECONNRESET');
        await expect(started).rejects.toThrow('RTSP connection closed: ECONNRESET');
        camera.drop('ECONNRESET');
        expect(closed).toHaveBeenCalledExactlyOnceWith('ECONNRESET');
    });

    it('closes the connection when the stream cannot be parsed', async () => {
        const camera = playingCamera();
        const client = new RtspClient(camera.channel, 'rtsp://cam/key');
        const closed = vi.fn();
        client.onClose(closed);
        await client.start();
        camera.push(utf8Encode('\x00\x01garbage\r\n\r\n'));
        expect(closed).toHaveBeenCalledExactlyOnceWith('lost synchronisation with the RTSP stream');
        expect(camera.isClosed()).toBe(true);
    });
});

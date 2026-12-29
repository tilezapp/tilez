import type { TcpChannel } from '@tilez/bridge';
import { utf8Decode, utf8Encode } from '@tilez/util';
import { basicAuthorization, canAnswerDigest, digestAuthorization, parseChallenges, type Challenge, type Credentials } from './rtsp_auth.ts';
import { RtspParser, header, type RtspTextMessage } from './rtsp_parser.ts';
import { parseRtspUrl, resolveControlUrl } from './rtsp_url.ts';
import { CODEC_NAMES, VIDEO_CODECS, type VideoCodec } from '../codec/video_codec.ts';
import {
    findVideoTrack,
    parseSdp,
    sdpAttribute,
    videoCodecs,
    type SdpVideoTrack,
    type SessionDescription,
} from './sdp.ts';

export class RtspError extends Error {
    override name = 'RtspError';
    /** Status code of the response, when the server answered. */
    readonly status: number | undefined;

    constructor(message: string, status?: number, options?: ErrorOptions) {
        super(message, options);
        this.status = status;
    }
}

export interface RtspClientOptions {
    userAgent?: string;
    /** How long a request may stay unanswered. Default 10 s. */
    requestTimeoutMs?: number;
    log?: (message: string) => void;
}

export interface RtspDescription {
    sdpText: string;
    sdp: SessionDescription;
    /** Base for the control URLs: Content-Base, Content-Location or the request URL. */
    baseUrl: string;
}

interface PendingRequest {
    resolve(response: RtspTextMessage) : void;
    reject(error: Error) : void;
    timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_SESSION_TIMEOUT_S = 60;

/**
 * RTSP 1.0 client (RFC 2326) for one video track, with RTP interleaved on the RTSP connection.
 * H.264 or H.265; Basic or Digest authentication with the URL's user and password (Digest computed
 * here, decision §12 item 7); no RTCP receiver reports.
 */
export class RtspClient {
    readonly #channel: TcpChannel;
    readonly #url: string;
    readonly #options: RtspClientOptions;
    readonly #credentials: Credentials | undefined;
    readonly #cnonce = randomHex(8);
    readonly #parser = new RtspParser();
    readonly #pending = new Map<number, PendingRequest>();
    readonly #interleavedListeners = new Set<(channel: number, payload: Uint8Array) => void>();
    readonly #closeListeners = new Set<(reason?: string) => void>();
    #cseq = 0;
    /** How requests sign in, once the camera asked: Basic's fixed value, or Digest's challenge and count. */
    #auth: { kind: 'basic'; value: string } | { kind: 'digest'; challenge: Challenge; nc: number } | undefined;
    #session: string | undefined;
    #sessionTimeoutS = DEFAULT_SESSION_TIMEOUT_S;
    #aggregateUrl: string;
    #keepAliveMethod = 'OPTIONS';
    #keepAliveTimer: ReturnType<typeof setInterval> | undefined;
    #closed = false;
    #rtpChannelId = 0;

    /** `channel` is an open connection to the host and port of `url` (see `parseRtspUrl`). */
    constructor(channel: TcpChannel, url: string, options: RtspClientOptions = {}) {
        const parsed = parseRtspUrl(url);
        this.#channel = channel;
        this.#url = parsed.requestUrl;
        this.#aggregateUrl = parsed.requestUrl;
        this.#options = options;
        if (parsed.username !== undefined) {
            this.#credentials = { username: parsed.username, password: parsed.password ?? '' };
        }
        channel.onData((chunk) => this.#receive(chunk));
        channel.onClose((reason) => this.#finish(reason ?? 'connection closed by the camera'));
    }

    /** Interleaved channel that carries the RTP packets of the track set up by `start`. */
    get rtpChannel() : number {
        return this.#rtpChannelId;
    }

    /** Every interleaved frame, RTP and RTCP. */
    onInterleaved(listener: (channel: number, payload: Uint8Array) => void) : () => void {
        this.#interleavedListeners.add(listener);

        return () => this.#interleavedListeners.delete(listener);
    }

    /** The RTP packets of the video track. */
    onRtp(listener: (packet: Uint8Array) => void) : () => void {
        return this.onInterleaved((channel, payload) => {
            if (channel === this.#rtpChannelId) {
                listener(payload);
            }
        });
    }

    /** Called once, when the connection is gone for any reason other than `stop`. */
    onClose(listener: (reason?: string) => void) : () => void {
        this.#closeListeners.add(listener);

        return () => this.#closeListeners.delete(listener);
    }

    /**
     * OPTIONS, DESCRIBE, SETUP and PLAY for the first video track in one of `codecs`: those the
     * device can decode, in order of preference.
     */
    async start(codecs: readonly VideoCodec[] = VIDEO_CODECS) : Promise<{ track: SdpVideoTrack; description: RtspDescription }> {
        await this.optionsRequest();
        const description = await this.describe();
        const track = findVideoTrack(description.sdp, codecs);
        if (!track) {
            throw new RtspError(noTrackReason(description.sdp, codecs));
        }
        await this.setup(resolveControlUrl(description.baseUrl, track.control));
        await this.play();

        return { track, description };
    }

    async optionsRequest() : Promise<string[]> {
        const response = await this.#request('OPTIONS', this.#url);
        const methods = (header(response, 'public') ?? '').split(',').map((method) => method.trim().toUpperCase());
        if (methods.includes('GET_PARAMETER')) {
            this.#keepAliveMethod = 'GET_PARAMETER';
        }
        return methods;
    }

    async describe() : Promise<RtspDescription> {
        const response = await this.#request('DESCRIBE', this.#url, { Accept: 'application/sdp' });
        const sdpText = utf8Decode(response.body);
        const sdp = parseSdp(sdpText);
        const baseUrl = header(response, 'content-base') ?? header(response, 'content-location') ?? this.#url;
        this.#aggregateUrl = resolveControlUrl(baseUrl, sdpAttribute(sdp.attributes, 'control'));

        return { sdpText, sdp, baseUrl };
    }

    async setup(trackUrl: string) : Promise<void> {
        const response = await this.#request('SETUP', trackUrl, {
            Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1',
        });
        // "id;timeout=60"
        const [id = '', ...parameters] = (header(response, 'session') ?? '').split(';');
        if (id.trim() === '') {
            throw new RtspError('SETUP answer has no Session header');
        }

        this.#session = id.trim();
        for (const parameter of parameters) {
            const match = /^\s*timeout\s*=\s*(\d+)/i.exec(parameter);
            if (match) {
                this.#sessionTimeoutS = Number(match[1]) || DEFAULT_SESSION_TIMEOUT_S;
            }
        }
        // The server may pick other channel numbers than the ones asked for.
        const transport = header(response, 'transport') ?? '';
        if (!/RTP\/AVP\/TCP/i.test(transport)) {
            throw new RtspError(`the camera did not accept interleaved TCP transport (${transport || 'no Transport header'})`);
        }

        const interleaved = /interleaved\s*=\s*(\d+)/i.exec(transport);
        this.#rtpChannelId = interleaved ? Number(interleaved[1]) : 0;
    }

    async play() : Promise<void> {
        await this.#request('PLAY', this.#aggregateUrl);

        // Half the session timeout, so that one lost keep-alive does not end the session.
        const intervalMs = Math.max(1, this.#sessionTimeoutS / 2) * 1000;
        this.#keepAliveTimer = setInterval(() => void this.#keepAlive(), intervalMs);
    }

    /** TEARDOWN, then closes the connection. Close listeners are not called. */
    async stop() : Promise<void> {
        if (this.#closed) {
            return;
        }

        this.#closeListeners.clear();
        if (this.#session !== undefined) {
            try {
                await this.#request('TEARDOWN', this.#aggregateUrl, {}, 2000);
            } catch {
                // The camera may already be gone; the connection is closed either way.
            }
        }
        this.#finish('stopped');
        await this.#closeChannel();
    }

    #log(message: string) : void {
        this.#options.log?.(message);
    }

    async #keepAlive() : Promise<void> {
        try {
            await this.#request(this.#keepAliveMethod, this.#aggregateUrl);
        } catch (error) {
            this.#log(`rtsp: keep-alive failed (${String(error)})`);
        }
    }

    async #closeChannel() : Promise<void> {
        try {
            await this.#channel.close();
        } catch {
            // Closing a connection that is already closed is not a problem.
        }
    }

    #receive(chunk: Uint8Array) : void {
        if (this.#closed) {
            return;
        }

        let messages;
        try {
            messages = this.#parser.push(chunk);
        } catch (error) {
            this.#finish(error instanceof Error ? error.message : String(error));
            void this.#closeChannel();

            return;
        }
        for (const message of messages) {
            if (message.kind === 'interleaved') {
                for (const listener of [...this.#interleavedListeners]) {
                    listener(message.channel, message.payload);
                }
            } else if (message.kind === 'response') {
                const cseq = Number(header(message, 'cseq'));
                const request = this.#pending.get(cseq);
                if (!request) {
                    this.#log(`rtsp: answer to unknown request ${cseq}`);
                    continue;
                }
                this.#pending.delete(cseq);
                clearTimeout(request.timer);
                request.resolve(message);
            } else {
                // Requests from the server (for example a keep-alive OPTIONS) are not answered.
                this.#log(`rtsp: ignored a request from the server: ${message.startLine}`);
            }
        }
    }

    #finish(reason: string) : void {
        if (this.#closed) {
            return;
        }

        this.#closed = true;
        clearInterval(this.#keepAliveTimer);
        const error = new RtspError(`RTSP connection closed: ${reason}`);
        for (const request of this.#pending.values()) {
            clearTimeout(request.timer);
            request.reject(error);
        }
        this.#pending.clear();
        for (const listener of [...this.#closeListeners]) {
            listener(reason);
        }
    }

    #send(method: string, url: string, headers: Record<string, string>, timeoutMs: number) : Promise<RtspTextMessage> {
        if (this.#closed) {
            return Promise.reject(new RtspError('RTSP connection closed'));
        }

        const cseq = ++this.#cseq;
        const lines = [`${method} ${url} RTSP/1.0`, `CSeq: ${cseq}`, `User-Agent: ${this.#options.userAgent ?? 'Tilez'}`];
        const authorization = this.#authorization(method, url);
        if (authorization !== undefined) {
            lines.push(`Authorization: ${authorization}`);
        }
        if (this.#session !== undefined) {
            lines.push(`Session: ${this.#session}`);
        }
        for (const [name, value] of Object.entries(headers)) {
            lines.push(`${name}: ${value}`);
        }

        const answer = new Promise<RtspTextMessage>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(cseq);
                reject(new RtspError(`${method} was not answered within ${timeoutMs} ms`));
            }, timeoutMs);
            this.#pending.set(cseq, { resolve, reject, timer });
        });
        void this.#write(cseq, method, utf8Encode(`${lines.join('\r\n')}\r\n\r\n`));

        return answer;
    }

    /** Sends a request; when that fails, its pending answer fails with the reason. */
    async #write(cseq: number, method: string, bytes: Uint8Array) : Promise<void> {
        try {
            await this.#channel.send(bytes);
        } catch (error) {
            const request = this.#pending.get(cseq);
            if (!request) {
                return;
            }

            this.#pending.delete(cseq);
            clearTimeout(request.timer);
            request.reject(new RtspError(`${method} could not be sent (${String(error)})`, undefined, { cause: error }));
        }
    }

    async #request(
        method: string,
        url: string,
        headers: Record<string, string> = {},
        timeoutMs = this.#options.requestTimeoutMs ?? 10_000,
    ) : Promise<RtspTextMessage> {
        let response = await this.#send(method, url, headers, timeoutMs);
        // Signed in again at most twice: once when first asked, once more for a stale nonce.
        for (let attempt = 0; response.status === 401 && attempt < 2; attempt++) {
            if (!this.#answer(parseChallenges(response.headers.get('www-authenticate') ?? []))) {
                break;
            }

            response = await this.#send(method, url, headers, timeoutMs);
        }
        if (response.status === 401) {
            throw new RtspError(this.#refusal(parseChallenges(response.headers.get('www-authenticate') ?? [])), 401);
        }
        if (response.status < 200 || response.status >= 300) {
            throw new RtspError(`${method} failed: ${response.status} ${response.reason}`.trim(), response.status);
        }

        return response;
    }

    /** The `Authorization` of a request, if the camera asked for one. */
    #authorization(method: string, url: string) : string | undefined {
        const auth = this.#auth;
        if (!auth || !this.#credentials) {
            return undefined;
        }
        if (auth.kind === 'basic') {
            return auth.value;
        }

        auth.nc++;

        return digestAuthorization({ credentials: this.#credentials, challenge: auth.challenge, method, uri: url, nc: auth.nc, cnonce: this.#cnonce });
    }

    /**
     * Takes up a camera's challenges, Digest before Basic: whether to ask again. Not when signed in
     * already, unless a Digest nonce went stale (the password was right).
     */
    #answer(challenges: readonly Challenge[]) : boolean {
        if (!this.#credentials) {
            return false;
        }

        const digest = challenges.find(canAnswerDigest);
        if (this.#auth) {
            if (this.#auth.kind !== 'digest' || !digest || digest.params.stale?.toLowerCase() !== 'true') {
                return false;
            }

            this.#auth = { kind: 'digest', challenge: digest, nc: 0 };

            return true;
        }
        if (digest) {
            this.#auth = { kind: 'digest', challenge: digest, nc: 0 };

            return true;
        }
        if (challenges.some((challenge) => challenge.scheme === 'basic')) {
            this.#auth = { kind: 'basic', value: basicAuthorization(this.#credentials) };

            return true;
        }

        return false;
    }

    /** Why the camera still refuses, in words. */
    #refusal(challenges: readonly Challenge[]) : string {
        if (!this.#credentials) {
            return 'the camera asks for a user name and password, and the address has none';
        }
        if (this.#auth) {
            return 'the camera refused the user name or password';
        }

        const schemes = challenges.map((challenge) => challenge.scheme).join(', ') || 'an unknown kind of';

        return `the camera asks for ${schemes} sign-in, which is not supported`;
    }
}

/** Why none of the stream's video tracks is played, in words: `codecs` are those the device can decode. */
function noTrackReason(sdp: SessionDescription, codecs: readonly VideoCodec[]) : string {
    const undecodable = VIDEO_CODECS.find((codec) => !codecs.includes(codec) && findVideoTrack(sdp, [codec]) !== null);
    if (undecodable) {
        return `this device cannot play ${CODEC_NAMES[undecodable]} video`;
    }

    const offered = videoCodecs(sdp).join(', ') || 'none';

    return `no H.264 or H.265 video track in the stream (video codecs offered: ${offered})`;
}

function randomHex(bytes: number) : string {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

import { describe, expect, it } from 'vitest';
import { concatBytes, utf8Decode, utf8Encode } from '@tilez/util';
import { RtspParseError, RtspParser, header, type RtspMessage } from '../../src/rtsp/rtsp_parser.ts';

function interleaved(channel: number, payload: Uint8Array) : Uint8Array {
    return concatBytes([Uint8Array.of(0x24, channel, payload.length >> 8, payload.length & 0xff), payload]);
}

const RESPONSE = utf8Encode(
    'RTSP/1.0 200 OK\r\nCSeq: 2\r\nContent-Type: application/sdp\r\nContent-Length: 5\r\n\r\nv=0\r\n',
);
const BIG = Uint8Array.from({ length: 3000 }, (_, i) => i % 251);
const STREAM = concatBytes([
    interleaved(0, Uint8Array.of(1, 2, 3)),
    RESPONSE,
    // A payload that contains "$" and a blank line must not confuse the parser.
    interleaved(1, utf8Encode('$\r\n\r\nRTSP/1.0 500')),
    interleaved(0, BIG),
    utf8Encode('RTSP/1.0 454 Session Not Found\r\nCSeq: 3\r\n\r\n'),
]);

function check(messages: RtspMessage[]) : void {
    expect(messages.map((message) => message.kind)).toEqual([
        'interleaved',
        'response',
        'interleaved',
        'interleaved',
        'response',
    ]);
    const [first, second, third, fourth, fifth] = messages;
    expect(first).toMatchObject({ channel: 0, payload: Uint8Array.of(1, 2, 3) });
    if (second?.kind !== 'response') {
        throw new Error('expected a response');
    }

    expect(second.status).toBe(200);
    expect(header(second, 'Content-Type')).toBe('application/sdp');
    expect(utf8Decode(second.body)).toBe('v=0\r\n');
    expect(third).toMatchObject({ channel: 1 });
    expect(fourth).toMatchObject({ channel: 0, payload: BIG });
    expect(fifth).toMatchObject({ status: 454, reason: 'Session Not Found' });
}

describe('RtspParser', () => {
    it('splits a stream that arrives in one piece', () => {
        check(new RtspParser().push(STREAM));
    });

    it.each([1, 2, 3, 7, 64, 1000])('gives the same result for chunks of %i bytes', (size) => {
        const parser = new RtspParser();
        const messages: RtspMessage[] = [];
        for (let offset = 0; offset < STREAM.length; offset += size) {
            // Copies: a real transport does not keep its chunks valid either.
            messages.push(...parser.push(STREAM.slice(offset, offset + size)).map(copy));
        }
        check(messages);
    });

    it('keeps repeated headers and reports server requests', () => {
        const [challenge, request] = new RtspParser().push(
            utf8Encode(
                'RTSP/1.0 401 Unauthorized\r\nCSeq: 1\r\nWWW-Authenticate: Digest realm="a"\r\nWWW-Authenticate: Basic realm="a"\r\n\r\n' +
                    'OPTIONS * RTSP/1.0\r\nCSeq: 9\r\n\r\n',
            ),
        );
        if (challenge?.kind !== 'response') {
            throw new Error('expected a response');
        }

        expect(challenge.headers.get('www-authenticate')).toEqual(['Digest realm="a"', 'Basic realm="a"']);
        expect(request).toMatchObject({ kind: 'request', startLine: 'OPTIONS * RTSP/1.0' });
    });

    it('fails on bytes that are neither a message nor a frame', () => {
        expect(() => new RtspParser().push(utf8Encode('garbage\r\n\r\n'))).toThrow(RtspParseError);
    });
});

function copy(message: RtspMessage) : RtspMessage {
    return message.kind === 'interleaved'
        ? { ...message, payload: message.payload.slice() }
        : { ...message, body: message.body.slice() };
}

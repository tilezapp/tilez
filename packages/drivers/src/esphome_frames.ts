import { concatBytes, encodeVarint, readVarint, utf8Decode } from '@tilez/util';
import { ESPHOME_PROLOGUE, NoiseDecryptError, NoiseHandshake, type NoiseCipher } from './esphome_noise.ts';

// How ESPHome's native API puts messages on the wire, on the client's side (esphome-driver spec §1),
// as aioesphomeapi's frame helpers do:
//
// - Plain: a zero byte, the payload's length and the message type as varints, then the payload.
// - Noise: every frame is a 1, a 2-byte length (big-endian) and that many bytes. The client opens
//   with an empty frame and its handshake message (behind a zero byte); the device answers with a
//   frame naming itself (1, its name, its MAC, each ending in a zero byte) and one with its handshake
//   message (behind a zero byte, or an error behind another byte). After that each frame is
//   encrypted, and holds the type and length (2 bytes each, big-endian) and the payload.
//
// The first byte a device sends says which it speaks, so a client that chose wrongly learns why.

export interface Packet {
    readonly type: number;
    readonly payload: Uint8Array;
}

/** What went wrong at the start, in words for the connection's test (EH-1). */
export class FrameError extends Error {
    readonly reason: 'needs-key' | 'no-encryption' | 'key-refused' | 'protocol';
    /** What went wrong in the protocol's own words, for the log; the message is for the person. */
    readonly detail: string;

    constructor(reason: FrameError['reason'], message: string, options?: ErrorOptions) {
        super(reason === 'protocol' ? 'Tilez could not talk to the device. Is it an ESPHome device, and is its address right?' : message, options);
        this.reason = reason;
        this.detail = message;
    }
}

/** The plain or Noise side of a client's connection. */
export interface FrameCodec {
    /** What the client sends as soon as the connection is open. */
    start() : Uint8Array;
    /** Takes what arrived; gives the packets it completes. Throws a FrameError on what it cannot take. */
    receive(data: Uint8Array) : Packet[];
    encode(packet: Packet) : Uint8Array;
    /** Whether packets can be sent: at once for plain, after the handshake for Noise. */
    readonly isReady: boolean;
}

const NEEDS_KEY = 'The device uses encryption: enter its encryption key (api: encryption: key: in its YAML).';
const NO_ENCRYPTION = 'The device does not use encryption: leave the key out, or add one to its YAML (api: encryption: key:).';
const KEY_REFUSED = 'The device refused the encryption key: check that it is the key in the device\'s YAML (api: encryption: key:).';

/** Frames bigger than this are refused: an ESP has far less memory, so it is a broken stream. */
const MAX_FRAME = 1 << 20;

export class PlainCodec implements FrameCodec {
    readonly isReady = true;
    #buffer: Uint8Array = new Uint8Array(0);

    start() : Uint8Array {
        return new Uint8Array(0);
    }

    receive(data: Uint8Array) : Packet[] {
        this.#buffer = concatBytes([this.#buffer, data]);
        const packets: Packet[] = [];

        while (this.#buffer.length > 0) {
            const preamble = this.#buffer[0];
            if (preamble === 1) {
                throw new FrameError('needs-key', NEEDS_KEY);
            }
            if (preamble !== 0) {
                throw new FrameError('protocol', `not ESPHome's native API (a frame starts with ${preamble})`);
            }

            const header = this.#header();
            if (!header) {
                break;
            }
            if (this.#buffer.length < header.end + header.length) {
                break;
            }

            packets.push({ type: header.type, payload: this.#buffer.slice(header.end, header.end + header.length) });
            this.#buffer = this.#buffer.slice(header.end + header.length);
        }

        return packets;
    }

    encode(packet: Packet) : Uint8Array {
        return concatBytes([Uint8Array.of(0), encodeVarint(packet.payload.length), encodeVarint(packet.type), packet.payload]);
    }

    /** The length and type after the zero byte, or undefined while they have not all arrived. */
    #header() : { length: number; type: number; end: number } | undefined {
        try {
            const length = readVarint(this.#buffer, 1);
            const type = readVarint(this.#buffer, length.end);
            if (length.high !== 0 || length.low > MAX_FRAME) {
                throw new FrameError('protocol', `a frame of ${length.low} bytes`);
            }

            return { length: length.low, type: type.low, end: type.end };
        } catch (error) {
            if (error instanceof FrameError) {
                throw error;
            }
            if (this.#buffer.length > 21) {
                throw new FrameError('protocol', 'a frame header that does not end', { cause: error });
            }

            return undefined;
        }
    }
}

type NoiseStep = 'hello' | 'handshake' | 'ready';

export class NoiseCodec implements FrameCodec {
    readonly #handshake: NoiseHandshake;
    #step: NoiseStep = 'hello';
    #buffer: Uint8Array = new Uint8Array(0);
    #send: NoiseCipher | undefined;
    #receive: NoiseCipher | undefined;
    #name: string | undefined;
    #mac: string | undefined;

    /** `psk`: the device's 32-byte key. `ephemeral`: fixed only in tests. */
    constructor(psk: Uint8Array, ephemeral?: Uint8Array) {
        this.#handshake = new NoiseHandshake('initiator', { psk, prologue: ESPHOME_PROLOGUE, ...(ephemeral ? { ephemeral } : {}) });
    }

    get isReady() : boolean {
        return this.#step === 'ready';
    }

    /** The name the device gave in its hello. */
    get name() : string | undefined {
        return this.#name;
    }

    get mac() : string | undefined {
        return this.#mac;
    }

    start() : Uint8Array {
        // An empty frame, then the handshake message behind a zero byte.
        return concatBytes([frame(new Uint8Array(0)), frame(concatBytes([Uint8Array.of(0), this.#handshake.writeMessage()]))]);
    }

    receive(data: Uint8Array) : Packet[] {
        this.#buffer = concatBytes([this.#buffer, data]);
        const packets: Packet[] = [];

        while (this.#buffer.length >= 3) {
            const preamble = this.#buffer[0];
            if (preamble === 0) {
                throw new FrameError('no-encryption', NO_ENCRYPTION);
            }
            if (preamble !== 1) {
                throw new FrameError('protocol', `not ESPHome's native API (a frame starts with ${preamble})`);
            }

            const length = ((this.#buffer[1] ?? 0) << 8) | (this.#buffer[2] ?? 0);
            if (this.#buffer.length < 3 + length) {
                break;
            }

            const body = this.#buffer.slice(3, 3 + length);
            this.#buffer = this.#buffer.slice(3 + length);
            const packet = this.#take(body);
            if (packet) {
                packets.push(packet);
            }
        }

        return packets;
    }

    encode(packet: Packet) : Uint8Array {
        if (!this.#send) {
            throw new FrameError('protocol', 'the handshake has not finished');
        }
        const length = packet.payload.length;
        const header = Uint8Array.of(packet.type >> 8, packet.type & 0xff, length >> 8, length & 0xff);

        return frame(this.#send.encrypt(concatBytes([header, packet.payload])));
    }

    #take(body: Uint8Array) : Packet | undefined {
        switch (this.#step) {
            case 'hello':
                this.#hello(body);
                return undefined;

            case 'handshake':
                this.#finishHandshake(body);
                return undefined;

            case 'ready':
                return this.#open(body);
        }
    }

    /** The device's hello: the protocol it chose, its name and its MAC. */
    #hello(body: Uint8Array) : void {
        if (body[0] !== 1) {
            throw new FrameError('protocol', `the device chose an unknown protocol (${body[0] ?? 'none'})`);
        }

        const fields = utf8Decode(body.subarray(1)).split('\0');
        this.#name = fields[0] || undefined;
        this.#mac = fields[1] || undefined;
        this.#step = 'handshake';
    }

    #finishHandshake(body: Uint8Array) : void {
        if (body.length === 0) {
            throw new FrameError('protocol', 'the device sent an empty handshake');
        }
        if (body[0] !== 0) {
            const explanation = utf8Decode(body.subarray(1));
            if (explanation === 'Handshake MAC failure') {
                throw new FrameError('key-refused', KEY_REFUSED);
            }
            throw new FrameError('protocol', `the handshake failed: ${explanation}`);
        }

        try {
            this.#handshake.readMessage(body.subarray(1));
        } catch (error) {
            throw new FrameError(error instanceof NoiseDecryptError ? 'key-refused' : 'protocol', error instanceof NoiseDecryptError ? KEY_REFUSED : `the handshake failed: ${String(error)}`, { cause: error });
        }

        const transport = this.#handshake.split();
        this.#send = transport.send;
        this.#receive = transport.receive;
        this.#step = 'ready';
    }

    #open(body: Uint8Array) : Packet {
        if (!this.#receive) {
            throw new FrameError('protocol', 'the handshake has not finished');
        }

        let message: Uint8Array;

        try {
            message = this.#receive.decrypt(body);
        } catch (error) {
            throw new FrameError('protocol', 'a message from the device did not open', { cause: error });
        }

        if (message.length < 4) {
            throw new FrameError('protocol', `a message of ${message.length} bytes`);
        }
        const type = ((message[0] ?? 0) << 8) | (message[1] ?? 0);

        return { type, payload: message.slice(4) };
    }
}

/** A Noise frame: 1, the length (2 bytes, big-endian), the body. */
function frame(body: Uint8Array) : Uint8Array {
    if (body.length > 0xffff) {
        throw new FrameError('protocol', `a frame of ${body.length} bytes is more than ESPHome takes`);
    }

    return concatBytes([Uint8Array.of(1, body.length >> 8, body.length & 0xff), body]);
}

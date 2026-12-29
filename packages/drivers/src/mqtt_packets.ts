import { concatBytes, utf8Decode, utf8Encode } from '@tilez/util';

// The packets of MQTT 3.1.1 (OASIS standard, sections 2 and 3) that a client which reads topics and
// publishes values needs (docs/specs/mqtt-driver.md MQ-3): no wills and no QoS 2, which the driver
// never asks for.

/** The packet types, as the first byte's high half gives them. */
export const PACKET = {
    connect: 1,
    connack: 2,
    publish: 3,
    puback: 4,
    subscribe: 8,
    suback: 9,
    unsubscribe: 10,
    unsuback: 11,
    pingreq: 12,
    pingresp: 13,
    disconnect: 14,
} as const;

const PROTOCOL_LEVEL_3_1_1 = 4;
const CLEAN_SESSION = 0x02;
const HAS_PASSWORD = 0x40;
const HAS_USERNAME = 0x80;
/** The flags the standard prescribes for SUBSCRIBE and UNSUBSCRIBE. */
const REQUEST_FLAGS = 0x02;
const QOS_1 = 0x02;
/** On a message that arrives: the broker kept it for new subscribers. */
const RETAIN = 0x01;
/** The most bytes a text field holds: its length is two bytes. */
const MAX_TEXT_BYTES = 0xffff;
/** The most bytes the length of a packet takes. */
const MAX_LENGTH_BYTES = 4;

/** What arrives is not MQTT: another service, or MQTT inside TLS. */
export class MqttFormatError extends Error {}

export interface Packet {
    readonly type: number;
    /** The first byte's low half. */
    readonly flags: number;
    readonly body: Uint8Array;
}

export interface Message {
    readonly topic: string;
    readonly payload: Uint8Array;
    /** A copy the broker kept, sent for a new subscription: it may be from long ago. */
    readonly isKept: boolean;
    /** Set where the broker wants an acknowledgement (QoS 1). */
    readonly packetId?: number;
}

export interface ConnectOptions {
    readonly clientId: string;
    readonly keepAliveS: number;
    readonly username?: string;
    readonly password?: string;
}

const uint16 = (value: number) : Uint8Array => Uint8Array.of((value >> 8) & 0xff, value & 0xff);

function textField(text: string) : Uint8Array {
    const bytes = utf8Encode(text);

    if (bytes.length > MAX_TEXT_BYTES) {
        throw new Error('a text is too long for MQTT');
    }

    return concatBytes([uint16(bytes.length), bytes]);
}

/** A length as MQTT writes it: 7 bits a byte, the lowest first, the high bit set while more follow. */
function encodeLength(length: number) : Uint8Array {
    const bytes: number[] = [];
    let rest = length;

    do {
        const low = rest % 128;

        rest = Math.floor(rest / 128);
        bytes.push(rest > 0 ? low | 0x80 : low);
    } while (rest > 0);

    return Uint8Array.from(bytes);
}

export function encodePacket(type: number, flags: number, parts: readonly Uint8Array[] = []) : Uint8Array {
    const body = concatBytes(parts);

    return concatBytes([Uint8Array.of((type << 4) | flags), encodeLength(body.length), body]);
}

export function encodeConnect({ clientId, keepAliveS, username, password }: ConnectOptions) : Uint8Array {
    const flags = CLEAN_SESSION | (username === undefined ? 0 : HAS_USERNAME) | (password === undefined ? 0 : HAS_PASSWORD);

    return encodePacket(PACKET.connect, 0, [
        textField('MQTT'),
        Uint8Array.of(PROTOCOL_LEVEL_3_1_1, flags),
        uint16(keepAliveS),
        textField(clientId),
        ...(username === undefined ? [] : [textField(username)]),
        ...(password === undefined ? [] : [textField(password)]),
    ]);
}

/** Subscribes at QoS 0: a value missed is followed by the next. */
export function encodeSubscribe(packetId: number, filters: readonly string[]) : Uint8Array {
    return encodePacket(PACKET.subscribe, REQUEST_FLAGS, [uint16(packetId), ...filters.flatMap((filter) => [textField(filter), Uint8Array.of(0)])]);
}

export function encodeUnsubscribe(packetId: number, filters: readonly string[]) : Uint8Array {
    return encodePacket(PACKET.unsubscribe, REQUEST_FLAGS, [uint16(packetId), ...filters.map(textField)]);
}

/** Publishes at QoS 1, so that the broker says it has the message; not retained. */
export function encodePublish(packetId: number, topic: string, payload: Uint8Array) : Uint8Array {
    return encodePacket(PACKET.publish, QOS_1, [textField(topic), uint16(packetId), payload]);
}

export const encodePuback = (packetId: number) : Uint8Array => encodePacket(PACKET.puback, 0, [uint16(packetId)]);

export function readUint16(bytes: Uint8Array, offset: number) : number {
    const high = bytes[offset];
    const low = bytes[offset + 1];

    if (high === undefined || low === undefined) {
        throw new MqttFormatError('a packet is cut short');
    }

    return (high << 8) | low;
}

export function decodePublish(packet: Packet) : Message {
    const topicEnd = 2 + readUint16(packet.body, 0);

    if (topicEnd > packet.body.length) {
        throw new MqttFormatError('a packet is cut short');
    }

    const topic = utf8Decode(packet.body.subarray(2, topicEnd));
    const qos = (packet.flags >> 1) & 0x03;
    const isKept = (packet.flags & RETAIN) !== 0;

    if (qos === 0) {
        return { topic, payload: packet.body.slice(topicEnd), isKept };
    }

    return { topic, payload: packet.body.slice(topicEnd + 2), isKept, packetId: readUint16(packet.body, topicEnd) };
}

/** Makes packets of the bytes as they arrive, in pieces of any size. */
export class PacketReader {
    /** What has arrived and is not read yet; joined only once a whole packet is there. */
    #pieces: Uint8Array[] = [];
    #length = 0;
    /** How many bytes the packet at the start takes, once its length is known. */
    #needed = 2;

    /** The packets that are whole now. Throws an `MqttFormatError` for what cannot be MQTT. */
    receive(data: Uint8Array) : Packet[] {
        this.#pieces.push(data);
        this.#length += data.length;

        const packets: Packet[] = [];

        while (this.#length >= this.#needed) {
            const [onlyPiece = data] = this.#pieces;
            const bytes = this.#pieces.length === 1 ? onlyPiece : concatBytes(this.#pieces);
            const packet = this.#first(bytes);
            const rest = packet ? bytes.subarray(packet.end) : bytes;

            this.#pieces = [rest];
            this.#length = rest.length;

            if (packet) {
                this.#needed = 2;
                packets.push(packet.packet);
            }
        }

        return packets;
    }

    /** The packet at the start; undefined, with `#needed` raised, when it is not whole. */
    #first(bytes: Uint8Array) : { packet: Packet; end: number } | undefined {
        const head = bytes[0] ?? 0;
        let length = 0;
        let offset = 1;

        for (; ; offset++) {
            const byte = bytes[offset];

            if (byte === undefined) {
                this.#needed = offset + 1;

                return undefined;
            }

            length += (byte & 0x7f) * 128 ** (offset - 1);

            if ((byte & 0x80) === 0) {
                break;
            }
            if (offset === MAX_LENGTH_BYTES) {
                throw new MqttFormatError('a packet has an impossible length');
            }
        }

        const start = offset + 1;
        const end = start + length;

        if (bytes.length < end) {
            this.#needed = end;

            return undefined;
        }

        return { packet: { type: head >> 4, flags: head & 0x0f, body: bytes.slice(start, end) }, end };
    }
}

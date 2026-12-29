import type { HostTcpSocket } from '@tilez/driver-sdk';
import { utf8Decode, utf8Encode } from '@tilez/util';
import { decodePublish, encodePacket, PACKET, PacketReader, readUint16, type Packet } from '../../src/mqtt_packets.ts';

// An MQTT broker's side, for the driver's tests: logins, subscriptions with + and #, retained
// messages, pings. What arrives is handled a microtask later, as on a network.

declare const queueMicrotask: (callback: () => void) => void;

const RETAIN = 0x01;
const REFUSED = 0x80;

export interface FakeBrokerOptions {
    /** Messages kept for new subscribers, by topic. */
    readonly retained?: Readonly<Record<string, string>>;
    /** The login it wants, as `username:password`. */
    readonly login?: string;
    /** Filters it refuses to let anyone read. */
    readonly refuses?: readonly string[];
    /** Packet types it does not answer. */
    readonly silentTo?: readonly number[];
    /** Hands its bytes over one at a time. */
    readonly isSlow?: boolean;
}

/** Whether a topic is one of a filter's (section 4.7). */
function matches(filter: string, topic: string) : boolean {
    const wanted = filter.split('/');
    const parts = topic.split('/');

    for (const [index, part] of wanted.entries()) {
        if (part === '#') {
            // `$SYS` is not among "everything".
            return index > 0 || !topic.startsWith('$');
        }
        if (parts[index] === undefined || (part !== '+' && part !== parts[index])) {
            return false;
        }
    }

    return wanted.length === parts.length;
}

export class FakeMqttBroker {
    readonly options: FakeBrokerOptions;
    readonly retained: Map<string, string>;
    /** What clients sent to topics: `topic payload`. */
    readonly published: string[] = [];
    /** Every filter subscribed to, and ended. */
    readonly subscribed: string[] = [];
    readonly unsubscribed: string[] = [];
    readonly clientIds: string[] = [];
    readonly connections: FakeConnection[] = [];
    pings = 0;

    constructor(options: FakeBrokerOptions = {}) {
        this.options = options;
        this.retained = new Map(Object.entries(options.retained ?? {}));
    }

    connect() : HostTcpSocket {
        const connection = new FakeConnection(this);

        this.connections.push(connection);

        return connection.socket;
    }

    get openConnections() : number {
        return this.connections.filter((connection) => !connection.isClosed).length;
    }

    /** A message from another client; at QoS 1 when it has a packet id. */
    send(topic: string, payload: string | Uint8Array, packetId?: number) : void {
        for (const connection of this.connections) {
            if (!connection.isClosed && connection.filters.some((filter) => matches(filter, topic))) {
                connection.deliver(topic, payload, false, packetId);
            }
        }
    }
}

export class FakeConnection {
    readonly socket: HostTcpSocket;
    readonly filters: string[] = [];
    readonly received: Packet[] = [];
    isClosed = false;
    readonly #broker: FakeMqttBroker;
    readonly #reader = new PacketReader();
    readonly #dataListeners = new Set<(data: Uint8Array) => void>();
    readonly #closeListeners = new Set<(reason?: string) => void>();

    constructor(broker: FakeMqttBroker) {
        this.#broker = broker;
        this.socket = {
            send: async (data) => {
                if (this.isClosed) {
                    throw new Error('the socket is closed');
                }

                queueMicrotask(() => this.#receive(data));
            },
            close: async () => this.close(),
            onData: (listener) => {
                this.#dataListeners.add(listener);

                return () => this.#dataListeners.delete(listener);
            },
            onClose: (listener) => {
                this.#closeListeners.add(listener);

                return () => this.#closeListeners.delete(listener);
            },
        };
    }

    close(reason?: string) : void {
        if (this.isClosed) {
            return;
        }

        this.isClosed = true;

        for (const listener of this.#closeListeners) {
            listener(reason);
        }
    }

    write(bytes: Uint8Array) : void {
        const pieces = this.#broker.options.isSlow ? [...bytes].map((byte) => Uint8Array.of(byte)) : [bytes];

        for (const piece of pieces) {
            for (const listener of this.#dataListeners) {
                listener(piece);
            }
        }
    }

    deliver(topic: string, payload: string | Uint8Array, isRetained: boolean, packetId?: number) : void {
        const name = utf8Encode(topic);
        const flags = (isRetained ? RETAIN : 0) | (packetId === undefined ? 0 : 0x02);
        const id = packetId === undefined ? [] : [Uint8Array.of(packetId >> 8, packetId & 0xff)];

        this.write(encodePacket(PACKET.publish, flags, [Uint8Array.of(name.length >> 8, name.length & 0xff), name, ...id, typeof payload === 'string' ? utf8Encode(payload) : payload]));
    }

    #receive(data: Uint8Array) : void {
        for (const packet of this.#reader.receive(data)) {
            this.received.push(packet);

            if (!this.#broker.options.silentTo?.includes(packet.type)) {
                this.#handle(packet);
            }
        }
    }

    #handle(packet: Packet) : void {
        switch (packet.type) {
            case PACKET.connect: {
                // After the protocol's name, level, flags and keep-alive: the texts.
                const [clientId = '', ...login] = textsFrom(packet.body, 10);
                const { login: wanted } = this.#broker.options;
                const isRefused = wanted !== undefined && wanted !== login.join(':');

                this.#broker.clientIds.push(clientId);
                this.write(encodePacket(PACKET.connack, 0, [Uint8Array.of(0, isRefused ? 5 : 0)]));

                if (isRefused) {
                    this.close();
                }
                break;
            }

            case PACKET.subscribe:
                this.#subscribe(packet);
                break;

            case PACKET.unsubscribe: {
                const filters = textsFrom(packet.body, 2);

                this.#broker.unsubscribed.push(...filters);

                for (const filter of filters) {
                    this.filters.splice(this.filters.indexOf(filter), 1);
                }

                this.write(encodePacket(PACKET.unsuback, 0, [packet.body.slice(0, 2)]));
                break;
            }

            case PACKET.publish: {
                const { topic, payload, packetId = 0 } = decodePublish(packet);

                this.#broker.published.push(`${topic} ${utf8Decode(payload)}`);
                this.write(encodePacket(PACKET.puback, 0, [Uint8Array.of(packetId >> 8, packetId & 0xff)]));
                break;
            }

            case PACKET.pingreq:
                this.#broker.pings++;
                this.write(encodePacket(PACKET.pingresp, 0));
                break;

            case PACKET.disconnect:
                this.close();
                break;
        }
    }

    #subscribe(packet: Packet) : void {
        // Each filter is followed by a byte for its QoS.
        const filters = textsFrom(packet.body, 2, 1);
        const isRefused = (filter: string) : boolean => this.#broker.options.refuses?.includes(filter) ?? false;

        this.#broker.subscribed.push(...filters);
        this.write(encodePacket(PACKET.suback, 0, [packet.body.slice(0, 2), Uint8Array.from(filters.map((filter) => (isRefused(filter) ? REFUSED : 0)))]));

        for (const filter of filters.filter((each) => !isRefused(each))) {
            this.filters.push(filter);

            for (const [topic, payload] of this.#broker.retained) {
                if (matches(filter, topic)) {
                    this.deliver(topic, payload, true);
                }
            }
        }
    }
}

function textsFrom(body: Uint8Array, start: number, bytesBetween = 0) : string[] {
    const texts: string[] = [];
    let offset = start;

    while (offset < body.length) {
        const end = offset + 2 + readUint16(body, offset);

        texts.push(utf8Decode(body.subarray(offset + 2, end)));
        offset = end + bytesBetween;
    }

    return texts;
}

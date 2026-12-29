import type { Host, HostTcpSocket } from '@tilez/driver-sdk';
import {
    decodePublish,
    encodeConnect,
    encodePacket,
    encodePuback,
    encodePublish,
    encodeSubscribe,
    encodeUnsubscribe,
    MqttFormatError,
    PACKET,
    PacketReader,
    readUint16,
    type Message,
    type Packet,
} from './mqtt_packets.ts';

// One connection to an MQTT broker (docs/specs/mqtt-driver.md MQ-3), over the host's TCP: it logs in,
// subscribes, publishes, and hands over each message that arrives.
//
// `keepAlive` pings the broker, and closes the connection to one that stays silent. The driver calls it
// from its own loop, so that the connection holds no timers.

export const DEFAULT_PORT = 1883;
const REQUEST_TIMEOUT_MS = 8_000;
/** What the broker is told: it drops a client that sends nothing for one and a half times this. */
const KEEP_ALIVE_S = 60;
/** Nothing sent, or nothing heard, for this long: a ping. */
export const PING_AFTER_MS = 20_000;
/** Nothing heard for this long, a ping included: the connection is taken as lost. */
export const LOST_AFTER_MS = 50_000;
/** Topics subscribed to in one request: a dashboard with hundreds stays within every broker's limits. */
const FILTERS_PER_REQUEST = 50;
const MAX_PACKET_ID = 0xffff;
/** A subscription's answer for a filter the broker refuses. */
const REFUSED = 0x80;

const NOT_MQTT = 'What answers there is not a plain MQTT broker. Check the port; an encrypted one (TLS, often 8883) is not supported yet.';

/** What the broker's answer to the login says (section 3.2.2.3). */
const LOGIN_REFUSALS: Readonly<Record<number, string>> = {
    1: 'The broker does not support MQTT 3.1.1.',
    2: 'The broker refused the name Tilez gave itself.',
    3: 'The broker is not available now.',
    4: 'The broker did not accept the username or password.',
    5: 'The broker does not let Tilez in: check the username and password.',
};

export interface ConnectionOptions {
    readonly address: string;
    readonly port: number;
    readonly username?: string;
    readonly password?: string;
}

interface Waiter {
    readonly type: number;
    /** Undefined for the login, whose answer carries none. */
    readonly packetId?: number;
    readonly resolve: (packet: Packet) => void;
    readonly reject: (error: Error) => void;
}

const TIMED_OUT: unique symbol = Symbol('timed out');

const asError = (error: unknown) : Error => (error instanceof Error ? error : new Error(String(error)));

/** A name of its own for each connection: a broker drops the client that has the name of a new one. */
const newClientId = () : string => `tilez${Math.random().toString(36).slice(2, 12)}`;

export class MqttConnection {
    readonly #host: Host;
    readonly #socket: HostTcpSocket;
    readonly #onMessage: (message: Message) => void;
    readonly #reader = new PacketReader();
    readonly #waiters = new Set<Waiter>();
    readonly #closeListeners = new Set<(reason?: string) => void>();
    #lastPacketId = 0;
    #lastHeard = Date.now();
    #lastSent = Date.now();
    #isClosed = false;
    #closeReason: string | undefined;

    private constructor(host: Host, socket: HostTcpSocket, onMessage: (message: Message) => void) {
        this.#host = host;
        this.#socket = socket;
        this.#onMessage = onMessage;
    }

    /** Connects and logs in. Rejects with what went wrong, in words for the user. */
    static async open(host: Host, options: ConnectionOptions, onMessage: (message: Message) => void) : Promise<MqttConnection> {
        let socket: HostTcpSocket;

        try {
            socket = await host.tcp(options.address, options.port);
        } catch (error) {
            throw new Error(`could not reach the broker at ${options.address}:${options.port}: ${asError(error).message}`, { cause: error });
        }

        const connection = new MqttConnection(host, socket, onMessage);

        try {
            await connection.#logIn(options);
        } catch (error) {
            await connection.close();
            throw error;
        }

        return connection;
    }

    get isClosed() : boolean {
        return this.#isClosed;
    }

    onClose(listener: (reason?: string) => void) : void {
        this.#closeListeners.add(listener);
    }

    /** Subscribes to topics or filters; gives those the broker refused. */
    async subscribe(filters: readonly string[]) : Promise<string[]> {
        const refused: string[] = [];

        for (let start = 0; start < filters.length; start += FILTERS_PER_REQUEST) {
            const batch = filters.slice(start, start + FILTERS_PER_REQUEST);
            const packetId = this.#nextPacketId();
            const answer = await this.#request(encodeSubscribe(packetId, batch), PACKET.suback, packetId, 'confirm a subscription');

            // After the packet's id, one answer per filter, in their order.
            refused.push(...batch.filter((_filter, index) => answer.body[2 + index] === REFUSED));
        }

        return refused;
    }

    async unsubscribe(filters: readonly string[]) : Promise<void> {
        if (filters.length === 0) {
            return;
        }

        const packetId = this.#nextPacketId();

        await this.#request(encodeUnsubscribe(packetId, filters), PACKET.unsuback, packetId, 'end a subscription');
    }

    /** Resolves once the broker has the message. */
    async publish(topic: string, payload: Uint8Array) : Promise<void> {
        const packetId = this.#nextPacketId();

        await this.#request(encodePublish(packetId, topic, payload), PACKET.puback, packetId, 'confirm the message');
    }

    async keepAlive(now: number = Date.now()) : Promise<void> {
        if (this.#isClosed) {
            return;
        }

        const silentMs = now - this.#lastHeard;

        if (silentMs >= LOST_AFTER_MS) {
            await this.#shutDown('the broker stopped answering');

            return;
        }

        // Also while messages come in: the broker counts what it hears from its client.
        if (silentMs >= PING_AFTER_MS || now - this.#lastSent >= PING_AFTER_MS) {
            await this.#send(encodePacket(PACKET.pingreq, 0));
        }
    }

    async close() : Promise<void> {
        if (this.#isClosed) {
            return;
        }

        try {
            await this.#send(encodePacket(PACKET.disconnect, 0));
        } catch {
            // The connection is gone already: closing it is all that is left.
        }

        await this.#shutDown();
    }

    async #logIn({ username, password }: ConnectionOptions) : Promise<void> {
        this.#socket.onData((data) => this.#receive(data));
        this.#socket.onClose((reason) => void this.#shutDown(`the broker closed the connection${reason ? `: ${reason}` : ''}`));

        const connect = encodeConnect({ clientId: newClientId(), keepAliveS: KEEP_ALIVE_S, ...(username === undefined ? {} : { username }), ...(password === undefined ? {} : { password }) });
        const answer = await this.#request(connect, PACKET.connack, undefined, 'answer the login');
        const code = answer.body[1] ?? 0;

        if (code !== 0) {
            throw new Error(LOGIN_REFUSALS[code] ?? `The broker refused the login (code ${code}).`);
        }
    }

    #receive(data: Uint8Array) : void {
        if (this.#isClosed) {
            return;
        }

        this.#lastHeard = Date.now();

        try {
            for (const packet of this.#reader.receive(data)) {
                this.#dispatch(packet);
            }
        } catch (error) {
            void this.#shutDown(error instanceof MqttFormatError ? NOT_MQTT : asError(error).message);
        }
    }

    #dispatch(packet: Packet) : void {
        // Every other packet has none: something that is not MQTT often gives itself away here.
        if (packet.type !== PACKET.publish && packet.flags !== 0) {
            throw new MqttFormatError(`a packet of type ${packet.type} has flags`);
        }

        switch (packet.type) {
            case PACKET.publish: {
                const message = decodePublish(packet);

                if (message.packetId !== undefined) {
                    void this.#acknowledge(message.packetId);
                }

                this.#onMessage(message);
                break;
            }

            case PACKET.connack:
                this.#answer(packet, undefined);
                break;

            case PACKET.suback:
            case PACKET.unsuback:
            case PACKET.puback:
                this.#answer(packet, readUint16(packet.body, 0));
                break;

            case PACKET.pingresp:
                break;

            default:
                throw new MqttFormatError(`a broker sends no packet of type ${packet.type}`);
        }
    }

    #answer(packet: Packet, packetId: number | undefined) : void {
        for (const waiter of this.#waiters) {
            if (waiter.type === packet.type && waiter.packetId === packetId) {
                this.#waiters.delete(waiter);
                waiter.resolve(packet);

                return;
            }
        }
    }

    async #acknowledge(packetId: number) : Promise<void> {
        try {
            await this.#send(encodePuback(packetId));
        } catch (error) {
            this.#host.log(`mqtt: could not acknowledge a message: ${asError(error).message}`);
        }
    }

    /** The next id no request is waiting with. */
    #nextPacketId() : number {
        const isTaken = (id: number) : boolean => [...this.#waiters].some((waiter) => waiter.packetId === id);

        do {
            this.#lastPacketId = (this.#lastPacketId % MAX_PACKET_ID) + 1;
        } while (isTaken(this.#lastPacketId));

        return this.#lastPacketId;
    }

    async #send(bytes: Uint8Array) : Promise<void> {
        if (this.#isClosed) {
            throw new Error(this.#closeReason ?? 'the connection to the broker is closed');
        }

        this.#lastSent = Date.now();
        await this.#socket.send(bytes);
    }

    /** Sends a request and waits for its answer; a broker that gives none is taken as lost. */
    async #request(bytes: Uint8Array, answerType: number, packetId: number | undefined, what: string) : Promise<Packet> {
        const answer = new Promise<Packet>((resolve, reject) => {
            this.#waiters.add({ type: answerType, ...(packetId === undefined ? {} : { packetId }), resolve, reject });
        });

        // Awaited below; marked handled for when the send fails or the timeout wins.
        answer.catch(() => undefined);
        await this.#send(bytes);

        const timeout = this.#host.sleep(REQUEST_TIMEOUT_MS).then((): typeof TIMED_OUT => TIMED_OUT);
        const result = await Promise.race([answer, timeout]);

        if (result === TIMED_OUT) {
            const reason = `the broker did not ${what} within ${REQUEST_TIMEOUT_MS / 1000} s`;

            await this.#shutDown(reason);
            throw new Error(reason);
        }

        return result;
    }

    async #shutDown(reason?: string) : Promise<void> {
        if (this.#isClosed) {
            return;
        }

        this.#isClosed = true;
        this.#closeReason = reason;

        const error = new Error(reason ?? 'the connection to the broker was closed');

        for (const waiter of this.#waiters) {
            waiter.reject(error);
        }

        this.#waiters.clear();

        for (const listener of this.#closeListeners) {
            listener(reason);
        }

        try {
            await this.#socket.close();
        } catch {
            // Closed by the other side already.
        }
    }
}

import type { Host, HostTcpSocket } from '@tilez/driver-sdk';
import { base64ToBytes, ProtobufMessage } from '@tilez/util';
import { FrameError, NoiseCodec, PlainCodec, type FrameCodec, type Packet } from './esphome_frames.ts';
import {
    decodeDeviceInfo,
    decodeDisconnectReason,
    decodeEntity,
    decodeHelloResponse,
    decodeSetKeyResponse,
    decodeState,
    encodeHelloRequest,
    encodeSetKeyRequest,
    encodeTimeResponse,
    MESSAGE,
    type DeviceInfo,
    type Entity,
    type EntityState,
    type HelloResponse,
} from './esphome_messages.ts';

// One connection to an ESPHome device's native API (esphome-driver spec EH-1, EH-5), over the host's
// TCP: the frames (plain, or Noise with the device's key), `Hello` and an empty `Authentication`
// (sent together without waiting, as aioesphomeapi does: a device without a password never answers
// it), then requests and the states it is subscribed to.
//
// - The device's pings are answered, and so is its question for the time.
// - `keepAlive` pings a device that has been silent, and closes the connection when it stays so.
//   The driver calls it from its own loop, so that the connection holds no timers.
// - A device closing the connection with a `DisconnectRequest` gets its answer.

export const DEFAULT_PORT = 6053;
/** What the device logs as its client. */
const CLIENT_INFO = 'Tilez';
const REQUEST_TIMEOUT_MS = 10_000;
/** Silent this long: a ping. */
export const PING_AFTER_MS = 20_000;
/** Silent this long, a ping included: the connection is taken as lost. */
export const LOST_AFTER_MS = 50_000;

export interface ConnectionOptions {
    readonly address: string;
    readonly port?: number;
    /** The device's encryption key, base64 as its YAML has it; absent for a device without encryption. */
    readonly key?: string;
    readonly timeoutMs?: number;
}

const NO_ENCRYPTION_OR_CLOSED = 'The device hung up. It may have no key (leave the key empty), or too many apps are connected to it.';

/** A device that wants a password: the old API's, which the driver does not take (spec §3). */
const PASSWORD_UNSUPPORTED = 'The device wants an API password, which Tilez does not support: give it an encryption key in its YAML (api: encryption: key:) instead.';

const TIMED_OUT: unique symbol = Symbol('timed out');

const asError = (error: unknown) : Error => (error instanceof Error ? error : new Error(String(error)));

/** The key, as 32 bytes, from the base64 in the YAML; an Error that says what is wrong with it. */
export function keyBytesOf(key: string) : Uint8Array {
    let bytes: Uint8Array;

    try {
        bytes = base64ToBytes(key.trim());
    } catch (error) {
        throw new Error('The encryption key is not base64: copy it from the device\'s YAML (api: encryption: key:).', { cause: error });
    }

    if (bytes.length !== 32) {
        throw new Error(`The encryption key is ${bytes.length} bytes, not 32: copy it whole from the device's YAML (api: encryption: key:).`);
    }

    return bytes;
}

interface Waiter {
    readonly accepts: (packet: Packet) => boolean;
    readonly resolve: (packet: Packet) => void;
    readonly reject: (error: Error) => void;
}

export class EsphomeConnection {
    readonly #host: Host;
    readonly #socket: HostTcpSocket;
    readonly #codec: FrameCodec;
    readonly #timeoutMs: number;
    #hello: HelloResponse | undefined;
    #waiters = new Set<Waiter>();
    #stateListeners = new Set<(state: EntityState) => void>();
    #closeListeners = new Set<(reason?: string) => void>();
    #closed = false;
    #closeReason: string | undefined;
    #lastHeard = Date.now();
    #pinged = false;
    #helloSent = false;

    private constructor(host: Host, socket: HostTcpSocket, codec: FrameCodec, timeoutMs: number) {
        this.#host = host;
        this.#socket = socket;
        this.#codec = codec;
        this.#timeoutMs = timeoutMs;
    }

    /** Connects and says hello. Rejects with what went wrong, a FrameError at the start. */
    static async open(host: Host, options: ConnectionOptions) : Promise<EsphomeConnection> {
        const port = options.port ?? DEFAULT_PORT;
        const codec = options.key === undefined ? new PlainCodec() : new NoiseCodec(keyBytesOf(options.key));
        let socket: HostTcpSocket;

        try {
            socket = await host.tcp(options.address, port);
        } catch (error) {
            throw new Error(`could not reach the device at ${options.address}:${port}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }

        const connection = new EsphomeConnection(host, socket, codec, options.timeoutMs ?? REQUEST_TIMEOUT_MS);

        try {
            await connection.#start();
        } catch (error) {
            await connection.close();
            throw error;
        }

        return connection;
    }

    /** The device's answer to `Hello`: its API version and name. */
    get hello() : HelloResponse {
        if (!this.#hello) {
            throw new Error('the connection has not said hello');
        }

        return this.#hello;
    }

    get isClosed() : boolean {
        return this.#closed;
    }

    async deviceInfo() : Promise<DeviceInfo> {
        const answer = await this.#request({ type: MESSAGE.deviceInfoRequest, payload: new Uint8Array(0) }, (packet) => packet.type === MESSAGE.deviceInfoResponse);

        return decodeDeviceInfo(answer.payload);
    }

    /** Every entity, in the device's order. Entities of domains the driver does not know are left out. */
    async listEntities() : Promise<Entity[]> {
        const entities: Entity[] = [];
        const collect = (packet: Packet) : boolean => {
            const entity = decodeEntity(packet.type, packet.payload);
            if (entity) {
                entities.push(entity);
            }

            return packet.type === MESSAGE.listEntitiesDone;
        };

        await this.#request({ type: MESSAGE.listEntitiesRequest, payload: new Uint8Array(0) }, collect);

        return entities;
    }

    /**
     * Gives a device without a key of its own its key (QE-6), on a connection opened with
     * `SETUP_KEY`. Resolves whether the device took it.
     */
    async setKey(key: Uint8Array) : Promise<boolean> {
        const answer = await this.#request({ type: MESSAGE.noiseEncryptionSetKeyRequest, payload: encodeSetKeyRequest(key) }, (packet) => packet.type === MESSAGE.noiseEncryptionSetKeyResponse);

        return decodeSetKeyResponse(answer.payload);
    }

    /** Asks for every state now, then each change as it happens. */
    async subscribeStates(listener: (state: EntityState) => void) : Promise<void> {
        this.#stateListeners.add(listener);
        await this.send({ type: MESSAGE.subscribeStatesRequest, payload: new Uint8Array(0) });
    }

    async send(packet: Packet) : Promise<void> {
        if (this.#closed) {
            throw new Error(`the connection to the device is closed${this.#closeReason ? `: ${this.#closeReason}` : ''}`);
        }

        await this.#socket.send(this.#codec.encode(packet));
    }

    onClose(listener: (reason?: string) => void) : () => void {
        this.#closeListeners.add(listener);

        return () => this.#closeListeners.delete(listener);
    }

    /** Pings a device silent for `PING_AFTER_MS`; closes the connection to one silent for `LOST_AFTER_MS`. */
    async keepAlive(now: number = Date.now()) : Promise<void> {
        if (this.#closed) {
            return;
        }

        const silentMs = now - this.#lastHeard;
        if (silentMs >= LOST_AFTER_MS) {
            this.#host.log(`esphome: nothing from the device for ${Math.round(silentMs / 1000)} s`);
            await this.#shutDown('the device stopped answering');
            return;
        }

        if (silentMs >= PING_AFTER_MS && !this.#pinged) {
            this.#pinged = true;
            await this.send({ type: MESSAGE.pingRequest, payload: new Uint8Array(0) });
        }
    }

    async close() : Promise<void> {
        if (this.#closed) {
            return;
        }

        if (this.#helloSent) {
            // A word to the device first, so that it frees the connection at once.
            await this.send({ type: MESSAGE.disconnectRequest, payload: new Uint8Array(0) }).catch(() => undefined);
        }

        await this.#shutDown();
    }

    // ---- Inside --------------------------------------------------------------------------------------

    async #start() : Promise<void> {
        const helloAnswered = this.#waitFor((packet) => packet.type === MESSAGE.helloResponse);
        // Its outcome is awaited below; a device that hangs up early rejects it before that.
        helloAnswered.catch(() => undefined);

        this.#socket.onData((data) => this.#receive(data));
        this.#socket.onClose((reason) => {
            // A device without encryption drops a client that opens with a Noise hello.
            if (this.#codec instanceof NoiseCodec && !this.#codec.isReady) {
                this.#fail(new FrameError('no-encryption', NO_ENCRYPTION_OR_CLOSED));
                return;
            }

            void this.#shutDown(reason ? `the device closed the connection: ${reason}` : 'the device closed the connection');
        });

        // A send that fails fails the connection, so the hello's outcome below says why.
        const opening = this.#codec.start();
        if (opening.length > 0) {
            await this.#socket.send(opening).catch((error: unknown) => this.#fail(asError(error)));
        }
        await this.#sayHelloWhenReady().catch((error: unknown) => this.#fail(asError(error)));

        const answer = await this.#withTimeout(helloAnswered, 'say hello');
        this.#hello = decodeHelloResponse(answer.payload);
        if (this.#hello.apiVersion.major !== 1) {
            throw new Error(`the device speaks version ${this.#hello.apiVersion.major}.${this.#hello.apiVersion.minor} of ESPHome's API, which Tilez does not know`);
        }
    }

    /** Hello and an empty authentication, as soon as the codec can send. */
    async #sayHelloWhenReady() : Promise<void> {
        if (this.#helloSent || !this.#codec.isReady || this.#closed) {
            return;
        }

        this.#helloSent = true;
        await this.send({ type: MESSAGE.helloRequest, payload: encodeHelloRequest(CLIENT_INFO) });
        await this.send({ type: MESSAGE.authenticationRequest, payload: new Uint8Array(0) });
    }

    #receive(data: Uint8Array) : void {
        if (this.#closed) {
            return;
        }

        this.#lastHeard = Date.now();
        this.#pinged = false;
        let packets: Packet[];

        try {
            packets = this.#codec.receive(data);
        } catch (error) {
            this.#fail(asError(error));
            return;
        }

        void this.#sayHelloWhenReady().catch((error: unknown) => this.#fail(asError(error)));

        for (const packet of packets) {
            try {
                this.#dispatch(packet);
            } catch (error) {
                this.#host.log(`esphome: a message of type ${packet.type} could not be read: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }

    #dispatch(packet: Packet) : void {
        switch (packet.type) {
            case MESSAGE.pingRequest:
                this.#reply({ type: MESSAGE.pingResponse, payload: new Uint8Array(0) });
                return;

            case MESSAGE.getTimeRequest:
                this.#reply({ type: MESSAGE.getTimeResponse, payload: encodeTimeResponse(Math.floor(Date.now() / 1000)) });
                return;

            case MESSAGE.disconnectRequest: {
                const reason = decodeDisconnectReason(packet.payload);
                this.#reply({ type: MESSAGE.disconnectResponse, payload: new Uint8Array(0) });
                void this.#shutDown(reason === 'provisioning_closed' ? 'the device closed its window for setting a key' : 'the device closed the connection');
                return;
            }

            case MESSAGE.authenticationResponse:
                // Sent only when the authentication failed: the device has a password.
                if (new ProtobufMessage(packet.payload).bool(1)) {
                    this.#fail(new Error(PASSWORD_UNSUPPORTED));
                }
                return;
        }

        const state = decodeState(packet.type, packet.payload);
        if (state) {
            for (const listener of this.#stateListeners) {
                listener(state);
            }
            return;
        }

        for (const waiter of this.#waiters) {
            if (waiter.accepts(packet)) {
                this.#waiters.delete(waiter);
                waiter.resolve(packet);
            }
        }
    }

    #reply(packet: Packet) : void {
        this.send(packet).catch((error: unknown) => {
            this.#host.log(`esphome: could not answer the device: ${error instanceof Error ? error.message : String(error)}`);
        });
    }

    /** Sends `packet` and waits until `accepts` takes one of the answers. */
    async #request(packet: Packet, accepts: (packet: Packet) => boolean) : Promise<Packet> {
        const answered = this.#waitFor(accepts);
        await this.send(packet);

        return this.#withTimeout(answered, `answer message ${packet.type}`);
    }

    #waitFor(accepts: (packet: Packet) => boolean) : Promise<Packet> {
        return new Promise<Packet>((resolve, reject) => {
            this.#waiters.add({ accepts, resolve, reject });
        });
    }

    async #withTimeout(answer: Promise<Packet>, what: string) : Promise<Packet> {
        // Seen by the race below; marked handled for when the timeout wins.
        answer.catch(() => undefined);
        const result = await Promise.race([answer, this.#host.sleep(this.#timeoutMs).then((): typeof TIMED_OUT => TIMED_OUT)]);

        if (result === TIMED_OUT) {
            await this.#shutDown(`the device did not ${what} within ${this.#timeoutMs / 1000} s`);
            throw new Error(`the device did not ${what} within ${this.#timeoutMs / 1000} s`);
        }

        return result;
    }

    #fail(error: Error) : void {
        if (this.#closed) {
            return;
        }

        for (const waiter of this.#waiters) {
            waiter.reject(error);
        }
        this.#waiters.clear();
        void this.#shutDown(error.message);
    }

    async #shutDown(reason?: string) : Promise<void> {
        if (this.#closed) {
            return;
        }

        this.#closed = true;
        this.#closeReason = reason;
        const error = new Error(reason ?? 'the connection to the device was closed');

        for (const waiter of this.#waiters) {
            waiter.reject(error);
        }
        this.#waiters.clear();

        for (const listener of this.#closeListeners) {
            listener(reason);
        }

        await this.#socket.close().catch(() => undefined);
    }
}

import type { HostTcpSocket } from '@tilez/driver-sdk';
import { concatBytes, encodeVarint, ProtobufMessage, ProtobufWriter, readVarint, utf8Encode } from '@tilez/util';
import type { Packet } from '../../src/esphome_frames.ts';
import { MESSAGE } from '../../src/esphome_messages.ts';
import { ESPHOME_PROLOGUE, NoiseDecryptError, NoiseHandshake, type NoiseTransport } from '../../src/esphome_noise.ts';

// An ESPHome device's side of the native API, for the driver's tests: plain or with a Noise key,
// the hello, device info, the entity list and the states it is given (as recorded payloads), pings.
// Each client gets a socket of its own; what arrives is handled a microtask later, as on a network.

declare const queueMicrotask: (callback: () => void) => void;

export interface FakeDeviceOptions {
    /** The device's 32-byte key; absent for a device without encryption. */
    readonly key?: Uint8Array;
    /**
     * Encryption supported, no key yet (esphome-driver §1.2): it takes plain clients and the setup
     * key (32 zero bytes), and a key given with NoiseEncryptionSetKeyRequest, after which it asks for that.
     */
    readonly provisionable?: boolean;
    readonly name?: string;
    readonly mac?: string;
    readonly friendlyName?: string;
    /** List messages, in order (ListEntitiesDone is added). */
    readonly entities?: readonly Packet[];
    /** State messages, sent on SubscribeStates. */
    readonly states?: readonly Packet[];
    /** The old API's password: the authentication is answered as failed. */
    readonly password?: boolean;
    /** No answer to these message types. */
    readonly silentTo?: readonly number[];
    /** Told of each packet a client sends (the browser-check kit's stand-in logs them). */
    readonly onPacket?: (packet: Packet) => void;
    /** Given every other packet, a command: the states it returns go to every subscribed client, as a device's do. */
    readonly onCommand?: (packet: Packet) => readonly Packet[];
}

export class FakeEsphomeDevice {
    readonly options: FakeDeviceOptions;
    /** Every packet a client sent, after its frames were opened. */
    readonly received: Packet[] = [];
    readonly connections: FakeDeviceConnection[] = [];
    /** Its key now: the one it started with, or the one it was given. */
    key: Uint8Array | undefined;
    isProvisionable: boolean;

    constructor(options: FakeDeviceOptions = {}) {
        this.options = options;
        this.key = options.key;
        this.isProvisionable = options.provisionable === true && options.key === undefined;
    }

    /** A new client's socket, as `host.tcp` gives it. */
    connect() : HostTcpSocket {
        const connection = new FakeDeviceConnection(this);
        this.connections.push(connection);

        return connection.socket;
    }

    /** Sends a packet to every subscribed client. */
    sendState(packet: Packet) : void {
        for (const connection of this.connections) {
            if (connection.isSubscribed) {
                connection.sendPacket(packet);
            }
        }
    }

    get openConnections() : number {
        return this.connections.filter((each) => !each.isClosed).length;
    }
}

type Listener<T> = (value: T) => void;

export class FakeDeviceConnection {
    readonly socket: HostTcpSocket;
    isSubscribed = false;
    isClosed = false;
    readonly #device: FakeEsphomeDevice;
    readonly #dataListeners = new Set<Listener<Uint8Array>>();
    readonly #closeListeners = new Set<Listener<string | undefined>>();
    #buffer: Uint8Array = new Uint8Array(0);
    #handshake: NoiseHandshake | undefined;
    #transport: NoiseTransport | undefined;
    #noiseStep: 'hello' | 'handshake' | 'ready' = 'hello';

    constructor(device: FakeEsphomeDevice) {
        this.#device = device;
        if (device.key) {
            this.#handshake = new NoiseHandshake('responder', { psk: device.key, prologue: ESPHOME_PROLOGUE });
        }

        this.socket = {
            send: async (data) => {
                if (this.isClosed) {
                    throw new Error('closed');
                }
                const copy = data.slice();
                queueMicrotask(() => this.#receive(copy));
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

    sendPacket(packet: Packet) : void {
        if (this.#transport) {
            const header = Uint8Array.of(packet.type >> 8, packet.type & 0xff, packet.payload.length >> 8, packet.payload.length & 0xff);
            this.#write(noiseFrame(this.#transport.send.encrypt(concatBytes([header, packet.payload]))));
        } else {
            this.#write(concatBytes([Uint8Array.of(0), encodeVarint(packet.payload.length), encodeVarint(packet.type), packet.payload]));
        }
    }

    close(reason?: string) : void {
        if (this.isClosed) {
            return;
        }
        this.isClosed = true;
        queueMicrotask(() => {
            for (const listener of this.#closeListeners) {
                listener(reason);
            }
        });
    }

    #write(data: Uint8Array) : void {
        if (this.isClosed) {
            return;
        }
        queueMicrotask(() => {
            for (const listener of this.#dataListeners) {
                listener(data);
            }
        });
    }

    /** What a client sent while the connection was open, even if it closed since. */
    #receive(data: Uint8Array) : void {
        this.#buffer = concatBytes([this.#buffer, data]);

        // Without a key yet: a client that opens with Noise gets the setup key.
        if (!this.#handshake && this.#device.isProvisionable && this.#buffer[0] === 1) {
            this.#handshake = new NoiseHandshake('responder', { psk: new Uint8Array(32), prologue: ESPHOME_PROLOGUE });
        }

        if (this.#handshake) {
            this.#receiveNoise();
        } else {
            this.#receivePlain();
        }
    }

    #receivePlain() : void {
        while (this.#buffer.length > 0) {
            if (this.#buffer[0] !== 0) {
                // A plain device answers a Noise hello in plain words, then hangs up.
                this.#write(Uint8Array.of(0));
                this.close();
                return;
            }
            let length: ReturnType<typeof readVarint>;
            let type: ReturnType<typeof readVarint>;
            try {
                length = readVarint(this.#buffer, 1);
                type = readVarint(this.#buffer, length.end);
            } catch {
                return;
            }
            if (this.#buffer.length < type.end + length.low) {
                return;
            }
            const payload = this.#buffer.slice(type.end, type.end + length.low);
            this.#buffer = this.#buffer.slice(type.end + length.low);
            this.#handle({ type: type.low, payload });
        }
    }

    #receiveNoise() : void {
        while (this.#buffer.length >= 3) {
            if (this.#buffer[0] !== 1) {
                // An encrypted device answers a plain client with a Noise frame.
                this.#write(noiseFrame(Uint8Array.of(1)));
                this.close();
                return;
            }
            const length = ((this.#buffer[1] ?? 0) << 8) | (this.#buffer[2] ?? 0);
            if (this.#buffer.length < 3 + length) {
                return;
            }
            const body = this.#buffer.slice(3, 3 + length);
            this.#buffer = this.#buffer.slice(3 + length);

            switch (this.#noiseStep) {
                case 'hello': {
                    // The client's empty hello: the device names itself.
                    this.#noiseStep = 'handshake';
                    const name = this.#device.options.name ?? 'fake-device';
                    const mac = this.#device.options.mac ?? '000000000000';
                    this.#write(noiseFrame(concatBytes([Uint8Array.of(1), utf8Encode(`${name}\0${mac}\0`)])));
                    break;
                }

                case 'handshake':
                    this.#finishHandshake(body);
                    break;

                case 'ready': {
                    const message = this.#transport!.receive.decrypt(body);
                    const type = ((message[0] ?? 0) << 8) | (message[1] ?? 0);
                    this.#handle({ type, payload: message.slice(4) });
                    break;
                }
            }
        }
    }

    #finishHandshake(body: Uint8Array) : void {
        const handshake = this.#handshake!;
        try {
            handshake.readMessage(body.subarray(1));
        } catch (error) {
            if (error instanceof NoiseDecryptError) {
                this.#write(noiseFrame(concatBytes([Uint8Array.of(1), utf8Encode('Handshake MAC failure')])));
                this.close();
                return;
            }
            throw error;
        }
        this.#write(noiseFrame(concatBytes([Uint8Array.of(0), handshake.writeMessage()])));
        this.#transport = handshake.split();
        this.#noiseStep = 'ready';
    }

    #handle(packet: Packet) : void {
        const options = this.#device.options;
        this.#device.received.push(packet);
        options.onPacket?.(packet);
        if (options.silentTo?.includes(packet.type)) {
            return;
        }

        const empty = new Uint8Array(0);

        switch (packet.type) {
            case MESSAGE.helloRequest:
                this.sendPacket({ type: MESSAGE.helloResponse, payload: new ProtobufWriter().uint(1, 1).uint(2, 19).string(3, '2026.10.2').string(4, options.name ?? 'fake-device').finish() });
                break;

            case MESSAGE.authenticationRequest:
                if (options.password) {
                    this.sendPacket({ type: MESSAGE.authenticationResponse, payload: new ProtobufWriter().bool(1, true).finish() });
                }
                break;

            case MESSAGE.deviceInfoRequest:
                this.sendPacket({
                    type: MESSAGE.deviceInfoResponse,
                    payload: new ProtobufWriter()
                        .string(2, options.name ?? 'fake-device')
                        .string(3, 'AA:BB:CC:DD:EE:FF')
                        .string(4, '2026.10.2')
                        .string(6, 'rpipicow')
                        .string(12, 'Raspberry Pi')
                        .string(13, options.friendlyName ?? 'Fake Device')
                        .bool(19, true)
                        .bool(26, this.#device.isProvisionable)
                        .finish(),
                });
                break;

            case MESSAGE.listEntitiesRequest:
                for (const entity of options.entities ?? []) {
                    this.sendPacket(entity);
                }
                this.sendPacket({ type: MESSAGE.listEntitiesDone, payload: empty });
                break;

            case MESSAGE.subscribeStatesRequest:
                this.isSubscribed = true;
                for (const state of options.states ?? []) {
                    this.sendPacket(state);
                }
                break;

            case MESSAGE.pingRequest:
                this.sendPacket({ type: MESSAGE.pingResponse, payload: empty });
                break;

            case MESSAGE.disconnectRequest:
                this.sendPacket({ type: MESSAGE.disconnectResponse, payload: empty });
                this.close();
                break;

            case MESSAGE.noiseEncryptionSetKeyRequest: {
                // Only over the setup key, as a device keeps it from plain clients.
                const key = new ProtobufMessage(packet.payload).bytes(1);
                const takes = this.#device.isProvisionable && this.#transport !== undefined && key.length === 32;
                if (takes) {
                    this.#device.key = key.slice();
                    this.#device.isProvisionable = false;
                }
                this.sendPacket({ type: MESSAGE.noiseEncryptionSetKeyResponse, payload: new ProtobufWriter().bool(1, takes).finish() });
                break;
            }

            default:
                for (const state of options.onCommand?.(packet) ?? []) {
                    this.#device.sendState(state);
                }
                break;
        }
    }
}

function noiseFrame(body: Uint8Array) : Uint8Array {
    return concatBytes([Uint8Array.of(1, body.length >> 8, body.length & 0xff), body]);
}

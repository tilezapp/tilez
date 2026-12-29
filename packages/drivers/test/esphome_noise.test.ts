import { describe, expect, it } from 'vitest';
import { ESPHOME_PROLOGUE, NoiseDecryptError, NoiseError, NoiseHandshake } from '../src/esphome_noise.ts';
import fixture from './fixtures/esphome/noise_nnpsk0.json' with { type: 'json' };

// Vectors made with the Python `noise` library (noiseprotocol 0.3.1), the one aioesphomeapi uses,
// with fixed ephemeral keys: an implementation independent of this one.
interface Vector {
    psk: string;
    initiatorEphemeral: string;
    responderEphemeral: string;
    prologue: string;
    message1: string;
    message2: string;
    handshakeHash: string;
    clientText: string;
    clientCipher1: string;
    clientCipher2: string;
    serverText: string;
    serverCipher1: string;
}

const vectors: readonly Vector[] = fixture.vectors;

const bytes = (hex: string) : Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (data: Uint8Array) : string => Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('');

describe('NoiseHandshake (NNpsk0)', () => {
    it('uses ESPHome\'s prologue', () => {
        expect(hex(ESPHOME_PROLOGUE)).toBe(vectors[0]?.prologue);
    });

    for (const [index, vector] of vectors.entries()) {
        it(`matches the Python library as the initiator (vector ${index})`, () => {
            const client = new NoiseHandshake('initiator', { psk: bytes(vector.psk), prologue: ESPHOME_PROLOGUE, ephemeral: bytes(vector.initiatorEphemeral) });

            expect(hex(client.writeMessage())).toBe(vector.message1);
            expect(client.readMessage(bytes(vector.message2)).length).toBe(0);

            const transport = client.split();

            expect(hex(transport.handshakeHash)).toBe(vector.handshakeHash);
            expect(hex(transport.send.encrypt(bytes(vector.clientText)))).toBe(vector.clientCipher1);
            expect(hex(transport.send.encrypt(bytes(vector.clientText)))).toBe(vector.clientCipher2);
            expect(hex(transport.receive.decrypt(bytes(vector.serverCipher1)))).toBe(vector.serverText);
        });

        it(`matches the Python library as the responder (vector ${index})`, () => {
            const device = new NoiseHandshake('responder', { psk: bytes(vector.psk), prologue: ESPHOME_PROLOGUE, ephemeral: bytes(vector.responderEphemeral) });

            expect(device.readMessage(bytes(vector.message1)).length).toBe(0);
            expect(hex(device.writeMessage())).toBe(vector.message2);

            const transport = device.split();

            expect(hex(transport.receive.decrypt(bytes(vector.clientCipher1)))).toBe(vector.clientText);
            expect(hex(transport.receive.decrypt(bytes(vector.clientCipher2)))).toBe(vector.clientText);
            expect(hex(transport.send.encrypt(bytes(vector.serverText)))).toBe(vector.serverCipher1);
        });
    }

    it('works with random ephemeral keys', () => {
        const psk = new Uint8Array(32).fill(7);
        const client = new NoiseHandshake('initiator', { psk, prologue: ESPHOME_PROLOGUE });
        const device = new NoiseHandshake('responder', { psk, prologue: ESPHOME_PROLOGUE });

        device.readMessage(client.writeMessage());
        client.readMessage(device.writeMessage());

        const clientSide = client.split();
        const deviceSide = device.split();

        expect(hex(clientSide.handshakeHash)).toBe(hex(deviceSide.handshakeHash));
        expect(hex(deviceSide.receive.decrypt(clientSide.send.encrypt(Uint8Array.of(1, 2, 3))))).toBe('010203');
    });

    it('fails on the device\'s side with a different key', () => {
        const client = new NoiseHandshake('initiator', { psk: new Uint8Array(32).fill(1), prologue: ESPHOME_PROLOGUE });
        const device = new NoiseHandshake('responder', { psk: new Uint8Array(32).fill(2), prologue: ESPHOME_PROLOGUE });

        expect(() => device.readMessage(client.writeMessage())).toThrow(NoiseDecryptError);
    });

    it('fails on a changed transport message, and keeps its counter', () => {
        const vector = vectors[0]!;
        const device = new NoiseHandshake('responder', { psk: bytes(vector.psk), prologue: ESPHOME_PROLOGUE, ephemeral: bytes(vector.responderEphemeral) });
        device.readMessage(bytes(vector.message1));
        device.writeMessage();
        const transport = device.split();
        const changed = bytes(vector.clientCipher1);
        changed[0]! ^= 1;

        expect(() => transport.receive.decrypt(changed)).toThrow(NoiseDecryptError);
        expect(hex(transport.receive.decrypt(bytes(vector.clientCipher1)))).toBe(vector.clientText);
    });

    it('refuses a key that is not 32 bytes, and messages out of turn', () => {
        expect(() => new NoiseHandshake('initiator', { psk: new Uint8Array(16) })).toThrow(NoiseError);

        const client = new NoiseHandshake('initiator', { psk: new Uint8Array(32) });

        expect(() => client.readMessage(new Uint8Array(48))).toThrow(NoiseError);
        expect(() => client.split()).toThrow(NoiseError);
    });
});

import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { concatBytes, hmacSha256, sha256, utf8Encode } from '@tilez/util';

// The Noise handshake ESPHome's native API encrypts with (esphome-driver spec EH-9):
// Noise_NNpsk0_25519_ChaChaPoly_SHA256 (noiseprotocol.org, revision 34), both roles, with the
// prologue ESPHome sets. Two messages, no static keys: the pre-shared key (the device's YAML
// `api: encryption: key:`) is what authenticates both sides.
//
//   -> psk, e        the client's ephemeral key, and an empty payload sealed with the psk
//   <- e, ee         the device's, and an empty payload sealed with both
//
// After it, a cipher each way, with a counter for the nonce and no associated data.
// X25519 and ChaCha20-Poly1305 are @noble's; SHA-256 and HMAC are @tilez/util's.

export const NOISE_PROTOCOL_NAME = 'Noise_NNpsk0_25519_ChaChaPoly_SHA256';
/** ESPHome's prologue: its name for the handshake and two zero bytes. */
export const ESPHOME_PROLOGUE = concatBytes([utf8Encode('NoiseAPIInit'), new Uint8Array(2)]);

const KEY_LENGTH = 32;
const TAG_LENGTH = 16;
/** Noise's limit on a message, and so on what a cipher seals at once. */
const MAX_MESSAGE = 65_535;

export class NoiseError extends Error {}

/** A message did not open: the key is wrong, or the bytes were changed. */
export class NoiseDecryptError extends NoiseError {}

/** Noise's HKDF with HMAC-SHA-256: three outputs; the callers that need two take the first two. */
function hkdf(chainingKey: Uint8Array, input: Uint8Array) : [Uint8Array, Uint8Array, Uint8Array] {
    const temporary = hmacSha256(chainingKey, input);
    const first = hmacSha256(temporary, Uint8Array.of(1));
    const second = hmacSha256(temporary, concatBytes([first, Uint8Array.of(2)]));
    const third = hmacSha256(temporary, concatBytes([second, Uint8Array.of(3)]));

    return [first, second, third];
}

/** ChaChaPoly's nonce: 4 zero bytes, then the counter as 64 bits little-endian. */
function nonceOf(counter: number) : Uint8Array {
    const nonce = new Uint8Array(12);
    const view = new DataView(nonce.buffer);
    view.setUint32(4, counter % 2 ** 32, true);
    view.setUint32(8, Math.floor(counter / 2 ** 32), true);

    return nonce;
}

/** One direction's cipher after the handshake (Noise's CipherState). */
export class NoiseCipher {
    readonly #key: Uint8Array;
    #counter = 0;

    constructor(key: Uint8Array) {
        this.#key = key;
    }

    encrypt(plaintext: Uint8Array, associatedData: Uint8Array = new Uint8Array(0)) : Uint8Array {
        if (plaintext.length + TAG_LENGTH > MAX_MESSAGE) {
            throw new NoiseError(`a message of ${plaintext.length} bytes is more than Noise takes`);
        }
        return chacha20poly1305(this.#key, nonceOf(this.#next()), associatedData).encrypt(plaintext);
    }

    decrypt(ciphertext: Uint8Array, associatedData: Uint8Array = new Uint8Array(0)) : Uint8Array {
        const nonce = nonceOf(this.#counter);
        let plaintext: Uint8Array;

        try {
            plaintext = chacha20poly1305(this.#key, nonce, associatedData).decrypt(ciphertext);
        } catch (error) {
            throw new NoiseDecryptError('a message did not open: the key is wrong, or it was changed on the way', { cause: error });
        }

        // Only a message that opened moves the counter on, as Noise says.
        this.#counter++;

        return plaintext;
    }

    #next() : number {
        if (this.#counter >= Number.MAX_SAFE_INTEGER) {
            throw new NoiseError('the cipher has used up its nonces');
        }

        return this.#counter++;
    }
}

export interface NoiseTransport {
    /** Seals what this side sends. */
    readonly send: NoiseCipher;
    /** Opens what the other side sends. */
    readonly receive: NoiseCipher;
    /** The handshake's hash: the same on both sides. */
    readonly handshakeHash: Uint8Array;
}

export interface NoiseOptions {
    /** The 32-byte pre-shared key. */
    readonly psk: Uint8Array;
    readonly prologue?: Uint8Array;
    /** This side's ephemeral private key; random when left out. Fixed only in tests. */
    readonly ephemeral?: Uint8Array;
}

/**
 * One NNpsk0 handshake. The initiator writes the first message and reads the second; the responder
 * the other way round. `split` gives the transport once both messages have passed.
 */
export class NoiseHandshake {
    readonly #initiator: boolean;
    readonly #psk: Uint8Array;
    readonly #ephemeralPrivate: Uint8Array;
    readonly #ephemeralPublic: Uint8Array;
    #hash: Uint8Array;
    #chainingKey: Uint8Array;
    #key: Uint8Array | undefined;
    #counter = 0;
    #remoteEphemeral: Uint8Array | undefined;
    #step = 0;

    constructor(role: 'initiator' | 'responder', options: NoiseOptions) {
        if (options.psk.length !== KEY_LENGTH) {
            throw new NoiseError(`the key must be ${KEY_LENGTH} bytes, not ${options.psk.length}`);
        }

        this.#initiator = role === 'initiator';
        this.#psk = options.psk;
        this.#ephemeralPrivate = options.ephemeral ?? x25519.utils.randomSecretKey();
        this.#ephemeralPublic = x25519.getPublicKey(this.#ephemeralPrivate);

        // The name is longer than a hash, so it is hashed (InitializeSymmetric).
        this.#hash = sha256(NOISE_PROTOCOL_NAME);
        this.#chainingKey = this.#hash;
        this.#mixHash(options.prologue ?? new Uint8Array(0));
    }

    get isDone() : boolean {
        return this.#step === 2;
    }

    /** The first message (initiator) or the second (responder), with an empty payload. */
    writeMessage() : Uint8Array {
        if (this.#initiator && this.#step === 0) {
            this.#step = 1;
            this.#mixKeyAndHash(this.#psk);

            return concatBytes([this.#writeEphemeral(), this.#encryptAndHash(new Uint8Array(0))]);
        }

        if (!this.#initiator && this.#step === 1) {
            this.#step = 2;
            const ephemeral = this.#writeEphemeral();
            this.#mixKey(this.#sharedSecret());

            return concatBytes([ephemeral, this.#encryptAndHash(new Uint8Array(0))]);
        }

        throw new NoiseError('not this side\'s turn to write');
    }

    /** Reads the other side's message; returns its payload. */
    readMessage(message: Uint8Array) : Uint8Array {
        if (message.length < KEY_LENGTH + TAG_LENGTH) {
            throw new NoiseError(`a handshake message of ${message.length} bytes is too short`);
        }

        if (!this.#initiator && this.#step === 0) {
            this.#step = 1;
            this.#mixKeyAndHash(this.#psk);
            this.#readEphemeral(message);

            return this.#decryptAndHash(message.subarray(KEY_LENGTH));
        }

        if (this.#initiator && this.#step === 1) {
            this.#step = 2;
            this.#readEphemeral(message);
            this.#mixKey(this.#sharedSecret());

            return this.#decryptAndHash(message.subarray(KEY_LENGTH));
        }

        throw new NoiseError('not the other side\'s turn to write');
    }

    split() : NoiseTransport {
        if (!this.isDone) {
            throw new NoiseError('the handshake has not finished');
        }
        const [first, second] = hkdf(this.#chainingKey, new Uint8Array(0));
        const toResponder = new NoiseCipher(first);
        const toInitiator = new NoiseCipher(second);

        return this.#initiator
            ? { send: toResponder, receive: toInitiator, handshakeHash: this.#hash }
            : { send: toInitiator, receive: toResponder, handshakeHash: this.#hash };
    }

    // ---- Tokens ------------------------------------------------------------------------------------

    /** `e`, with the psk modifier: the key goes into the hash and the chaining key. */
    #writeEphemeral() : Uint8Array {
        this.#mixHash(this.#ephemeralPublic);
        this.#mixKey(this.#ephemeralPublic);

        return this.#ephemeralPublic;
    }

    #readEphemeral(message: Uint8Array) : void {
        const remote = message.slice(0, KEY_LENGTH);
        this.#remoteEphemeral = remote;
        this.#mixHash(remote);
        this.#mixKey(remote);
    }

    /** `ee`. */
    #sharedSecret() : Uint8Array {
        if (!this.#remoteEphemeral) {
            throw new NoiseError('no ephemeral key from the other side');
        }

        return x25519.getSharedSecret(this.#ephemeralPrivate, this.#remoteEphemeral);
    }

    // ---- SymmetricState ----------------------------------------------------------------------------

    #mixHash(data: Uint8Array) : void {
        this.#hash = sha256(concatBytes([this.#hash, data]));
    }

    #mixKey(input: Uint8Array) : void {
        const [chainingKey, key] = hkdf(this.#chainingKey, input);
        this.#chainingKey = chainingKey;
        this.#key = key;
        this.#counter = 0;
    }

    #mixKeyAndHash(input: Uint8Array) : void {
        const [chainingKey, hash, key] = hkdf(this.#chainingKey, input);
        this.#chainingKey = chainingKey;
        this.#mixHash(hash);
        this.#key = key;
        this.#counter = 0;
    }

    #encryptAndHash(plaintext: Uint8Array) : Uint8Array {
        const ciphertext = this.#key ? chacha20poly1305(this.#key, nonceOf(this.#counter++), this.#hash).encrypt(plaintext) : plaintext;
        this.#mixHash(ciphertext);

        return ciphertext;
    }

    #decryptAndHash(ciphertext: Uint8Array) : Uint8Array {
        let plaintext = ciphertext;

        if (this.#key) {
            try {
                plaintext = chacha20poly1305(this.#key, nonceOf(this.#counter), this.#hash).decrypt(ciphertext);
            } catch (error) {
                throw new NoiseDecryptError('the handshake did not open: the two sides have different keys', { cause: error });
            }
            this.#counter++;
        }

        this.#mixHash(ciphertext);

        return plaintext;
    }
}

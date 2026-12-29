/** Removes the emulation prevention bytes (the 03 in 00 00 03) from a NAL unit payload. */
export function unescapeRbsp(bytes: Uint8Array) : Uint8Array {
    const result = new Uint8Array(bytes.length);
    let length = 0;
    let zeros = 0;
    for (const byte of bytes) {
        if (zeros >= 2 && byte === 3) {
            zeros = 0;
            continue;
        }
        zeros = byte === 0 ? zeros + 1 : 0;
        result[length++] = byte;
    }
    return result.subarray(0, length);
}

/** Reads the payload of a NAL unit (after `unescapeRbsp`) bit by bit, the most significant first. */
export class BitReader {
    #position = 0;
    readonly #bytes: Uint8Array;

    constructor(bytes: Uint8Array) {
        this.#bytes = bytes;
    }

    bit() : number {
        const byte = this.#bytes[this.#position >> 3];
        if (byte === undefined) {
            throw new RangeError('read past the end of the NAL unit');
        }

        return (byte >> (7 - (this.#position++ & 7))) & 1;
    }

    /** Up to 32 bits, as an unsigned number. */
    bits(count: number) : number {
        let value = 0;
        for (let i = 0; i < count; i++) {
            value = value * 2 + this.bit();
        }
        return value;
    }

    skip(count: number) : void {
        if (this.#position + count > this.#bytes.length * 8) {
            throw new RangeError('read past the end of the NAL unit');
        }

        this.#position += count;
    }

    /** Unsigned Exp-Golomb. */
    ue() : number {
        let zeros = 0;
        while (this.bit() === 0) {
            if (++zeros > 32) {
                throw new RangeError('invalid Exp-Golomb code');
            }
        }
        return 2 ** zeros - 1 + this.bits(zeros);
    }

    /** Signed Exp-Golomb. */
    se() : number {
        const value = this.ue();

        return value % 2 === 0 ? -(value / 2) : (value + 1) / 2;
    }
}

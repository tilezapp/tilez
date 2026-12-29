import { concatBytes, utf8Decode, utf8Encode } from './bytes.ts';

// The protobuf wire format (protobuf.dev, "Encoding"), without schemas or generated code: a writer
// that puts fields together and a reader that hands back each field's raw value, for a protocol
// that needs a handful of messages (ESPHome's native API).
//
// - Proto3 rules: the writer leaves out a field that holds its default (0, false, '', empty), and the
//   reader gives the default for a field that is absent, and the last value of one that repeats.
// - Repeated numbers are read packed or not, as proto3 allows a sender either.
// - Numbers are JavaScript numbers: a 64-bit varint beyond 2^53 loses its low bits.
// - Groups (wire types 3 and 4) are refused: proto3 has none.

const VARINT = 0;
const FIXED64 = 1;
const LENGTH_DELIMITED = 2;
const FIXED32 = 5;

const TWO_32 = 2 ** 32;

/** One field as it came: its number, its wire type, and its value (the varint's 64 bits, or the bytes). */
export interface ProtobufField {
    readonly number: number;
    readonly wireType: 0 | 1 | 2 | 5;
    /** A varint's low and high 32 bits, unsigned; a fixed field's too (fixed32: `high` is 0). */
    readonly low: number;
    readonly high: number;
    /** A length-delimited field's bytes; empty for the other wire types. */
    readonly bytes: Uint8Array;
}

export class ProtobufError extends Error {}

export class ProtobufWriter {
    #parts: Uint8Array[] = [];

    /** An unsigned number, up to 2^53: uint32, uint64, an enum. */
    uint(field: number, value: number) : this {
        if (value !== 0) {
            this.#tag(field, VARINT);
            this.#varint(value);
        }

        return this;
    }

    /** A repeated unsigned number, one field each, zeros included (a repeated field keeps every value). */
    uints(field: number, values: readonly number[]) : this {
        for (const value of values) {
            this.#tag(field, VARINT);
            this.#varint(value);
        }

        return this;
    }

    /** A signed 32-bit number (int32): a negative one takes ten bytes, as protobuf sends it. */
    int32(field: number, value: number) : this {
        if (value === 0) {
            return this;
        }
        this.#tag(field, VARINT);
        if (value >= 0) {
            this.#varint(value);
        } else {
            this.#varint64(value >>> 0, 0xffffffff);
        }

        return this;
    }

    /** A signed number, zigzag-encoded (sint32). */
    sint32(field: number, value: number) : this {
        return this.uint(field, ((value << 1) ^ (value >> 31)) >>> 0);
    }

    bool(field: number, value: boolean) : this {
        return this.uint(field, value ? 1 : 0);
    }

    fixed32(field: number, value: number) : this {
        if (value === 0) {
            return this;
        }
        const bytes = new Uint8Array(4);
        new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
        this.#tag(field, FIXED32);
        this.#parts.push(bytes);

        return this;
    }

    float(field: number, value: number) : this {
        if (value === 0 && !Object.is(value, -0)) {
            return this;
        }
        const bytes = new Uint8Array(4);
        new DataView(bytes.buffer).setFloat32(0, value, true);
        this.#tag(field, FIXED32);
        this.#parts.push(bytes);

        return this;
    }

    string(field: number, value: string) : this {
        return value === '' ? this : this.bytes(field, utf8Encode(value));
    }

    /** A repeated string, empty ones included. */
    strings(field: number, values: readonly string[]) : this {
        for (const value of values) {
            const bytes = utf8Encode(value);
            this.#tag(field, LENGTH_DELIMITED);
            this.#varint(bytes.length);
            this.#parts.push(bytes);
        }

        return this;
    }

    bytes(field: number, value: Uint8Array) : this {
        if (value.length === 0) {
            return this;
        }
        this.#tag(field, LENGTH_DELIMITED);
        this.#varint(value.length);
        this.#parts.push(value);

        return this;
    }

    /** A sub-message, written by `write`. */
    message(field: number, write: (writer: ProtobufWriter) => void) : this {
        const writer = new ProtobufWriter();
        write(writer);
        const bytes = writer.finish();
        this.#tag(field, LENGTH_DELIMITED);
        this.#varint(bytes.length);
        this.#parts.push(bytes);

        return this;
    }

    finish() : Uint8Array {
        return concatBytes(this.#parts);
    }

    #tag(field: number, wireType: number) : void {
        if (!Number.isInteger(field) || field < 1 || field > 0x1fffffff) {
            throw new ProtobufError(`not a field number: ${field}`);
        }
        this.#varint(field * 8 + wireType);
    }

    #varint(value: number) : void {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new ProtobufError(`not an unsigned integer: ${value}`);
        }
        this.#varint64(value % TWO_32, Math.floor(value / TWO_32));
    }

    #varint64(low: number, high: number) : void {
        const bytes: number[] = [];
        let lowBits = low >>> 0;
        let highBits = high >>> 0;

        while (highBits !== 0 || lowBits > 0x7f) {
            bytes.push((lowBits & 0x7f) | 0x80);
            lowBits = ((lowBits >>> 7) | (highBits << 25)) >>> 0;
            highBits >>>= 7;
        }

        bytes.push(lowBits);
        this.#parts.push(Uint8Array.from(bytes));
    }
}

/** Reads a varint at `offset`: its low and high 32 bits, and where it ends. */
export function readVarint(bytes: Uint8Array, offset: number) : { low: number; high: number; end: number } {
    let low = 0;
    let high = 0;
    let position = offset;

    for (let shift = 0; shift < 70; shift += 7) {
        const byte = bytes[position];
        if (byte === undefined) {
            throw new ProtobufError('a varint runs past the end');
        }
        position++;
        const bits = byte & 0x7f;
        if (shift < 28) {
            low |= bits << shift;
        } else if (shift === 28) {
            low |= bits << 28;
            high |= bits >>> 4;
        } else {
            high |= bits << (shift - 32);
        }

        if ((byte & 0x80) === 0) {
            return { low: low >>> 0, high: high >>> 0, end: position };
        }
    }

    throw new ProtobufError('a varint longer than ten bytes');
}

/** Writes `value` (unsigned, up to 2^53) as a varint on its own: for frames, not fields. */
export function encodeVarint(value: number) : Uint8Array {
    const bytes: number[] = [];
    let rest = value;

    if (!Number.isSafeInteger(rest) || rest < 0) {
        throw new ProtobufError(`not an unsigned integer: ${value}`);
    }

    while (rest > 0x7f) {
        bytes.push((rest % 128) | 0x80);
        rest = Math.floor(rest / 128);
    }

    bytes.push(rest);

    return Uint8Array.from(bytes);
}

/** A decoded message: its fields by number, in the order they came. */
export class ProtobufMessage {
    readonly #fields = new Map<number, ProtobufField[]>();

    constructor(bytes: Uint8Array) {
        let offset = 0;

        while (offset < bytes.length) {
            const tag = readVarint(bytes, offset);
            offset = tag.end;
            const number = tag.low >>> 3;
            const wireType = tag.low & 7;
            let field: ProtobufField;

            switch (wireType) {
                case VARINT: {
                    const value = readVarint(bytes, offset);
                    offset = value.end;
                    field = { number, wireType, low: value.low, high: value.high, bytes: new Uint8Array(0) };
                    break;
                }

                case FIXED64: {
                    const view = this.#view(bytes, offset, 8);
                    field = { number, wireType, low: view.getUint32(0, true), high: view.getUint32(4, true), bytes: new Uint8Array(0) };
                    offset += 8;
                    break;
                }

                case LENGTH_DELIMITED: {
                    const length = readVarint(bytes, offset);
                    offset = length.end;
                    if (length.high !== 0 || offset + length.low > bytes.length) {
                        throw new ProtobufError(`field ${number} runs past the end`);
                    }
                    field = { number, wireType, low: 0, high: 0, bytes: bytes.subarray(offset, offset + length.low) };
                    offset += length.low;
                    break;
                }

                case FIXED32: {
                    const view = this.#view(bytes, offset, 4);
                    field = { number, wireType, low: view.getUint32(0, true), high: 0, bytes: bytes.subarray(offset, offset + 4) };
                    offset += 4;
                    break;
                }

                default:
                    throw new ProtobufError(`field ${number} has wire type ${wireType}, which proto3 does not use`);
            }

            if (number === 0) {
                throw new ProtobufError('a field numbered 0');
            }

            const fields = this.#fields.get(number) ?? [];
            fields.push(field);
            this.#fields.set(number, fields);
        }
    }

    has(field: number) : boolean {
        return this.#fields.has(field);
    }

    /** Every occurrence of `field`, as it came. */
    fields(field: number) : readonly ProtobufField[] {
        return this.#fields.get(field) ?? [];
    }

    /** uint32, an enum: the low 32 bits. */
    uint32(field: number) : number {
        return this.#last(field)?.low ?? 0;
    }

    /** uint64, up to 2^53. */
    uint64(field: number) : number {
        const last = this.#last(field);

        return last ? last.high * TWO_32 + last.low : 0;
    }

    int32(field: number) : number {
        return (this.#last(field)?.low ?? 0) | 0;
    }

    sint32(field: number) : number {
        const value = this.uint32(field);

        return (value >>> 1) ^ -(value & 1);
    }

    bool(field: number) : boolean {
        const last = this.#last(field);

        return last !== undefined && (last.low !== 0 || last.high !== 0);
    }

    fixed32(field: number) : number {
        return this.#last(field)?.low ?? 0;
    }

    float(field: number) : number {
        const last = this.#last(field);
        if (!last || last.wireType !== FIXED32) {
            return 0;
        }
        const view = new DataView(new ArrayBuffer(4));
        view.setUint32(0, last.low, true);

        return view.getFloat32(0, true);
    }

    string(field: number) : string {
        const last = this.#last(field);

        return last ? utf8Decode(last.bytes) : '';
    }

    bytes(field: number) : Uint8Array {
        return this.#last(field)?.bytes ?? new Uint8Array(0);
    }

    message(field: number) : ProtobufMessage | undefined {
        const last = this.#last(field);

        return last ? new ProtobufMessage(last.bytes) : undefined;
    }

    strings(field: number) : string[] {
        return this.fields(field).map((each) => utf8Decode(each.bytes));
    }

    messages(field: number) : ProtobufMessage[] {
        return this.fields(field).map((each) => new ProtobufMessage(each.bytes));
    }

    /** A repeated uint32 or enum, packed or one field each. */
    uint32s(field: number) : number[] {
        const values: number[] = [];

        for (const each of this.fields(field)) {
            if (each.wireType !== LENGTH_DELIMITED) {
                values.push(each.low);
                continue;
            }

            let offset = 0;

            while (offset < each.bytes.length) {
                const value = readVarint(each.bytes, offset);
                values.push(value.low);
                offset = value.end;
            }
        }

        return values;
    }

    #last(field: number) : ProtobufField | undefined {
        const fields = this.#fields.get(field);

        return fields?.[fields.length - 1];
    }

    #view(bytes: Uint8Array, offset: number, length: number) : DataView {
        if (offset + length > bytes.length) {
            throw new ProtobufError('a fixed field runs past the end');
        }

        return new DataView(bytes.buffer, bytes.byteOffset + offset, length);
    }
}

import { utf8Decode, utf8Encode } from '@tilez/util';

// What an MQTT message says (docs/specs/mqtt-driver.md MQ-6 to MQ-8), and the message a command
// sends (MQ-10). MQTT gives a message no type: a sender writes a number, a word or JSON as text.

/** Larger messages (pictures, a gateway's list of devices) are not kept. */
export const MAX_PAYLOAD_BYTES = 256 * 1024;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const ON_OFF = /^(?:on|off)$/i;
/** What decoding leaves of bytes that are no text. */
const NOT_TEXT = /[\0\uFFFD]/;

/** The words senders use for on and off, each pair as one of them was seen. */
const ON_OFF_WORDS: readonly (readonly [unknown, unknown])[] = [
    ['ON', 'OFF'],
    ['on', 'off'],
    ['On', 'Off'],
    [true, false],
    ['True', 'False'],
    [1, 0],
];

export type Payload = { readonly ok: true; readonly raw: unknown } | { readonly ok: false; readonly reason: string };

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawOf(text: string) : unknown {
    if (NUMBER.test(text)) {
        return Number(text);
    }

    try {
        return JSON.parse(text) as unknown;
    } catch {
        // Not JSON: a word, or a text.
        return text;
    }
}

/** A message as its sender meant it: a number, true or false, a JSON object or list, else its text. */
export function readPayload(bytes: Uint8Array) : Payload {
    if (bytes.length > MAX_PAYLOAD_BYTES) {
        return { ok: false, reason: 'its message is too large to show' };
    }

    const text = utf8Decode(bytes).trim();

    if (text === '') {
        return { ok: false, reason: 'its last message was empty' };
    }
    if (NOT_TEXT.test(text)) {
        return { ok: false, reason: 'its message is not text' };
    }

    return { ok: true, raw: rawOf(text) };
}

/** The values in a JSON message, each by its path (`battery`, `ENERGY.Power`): objects opened, lists left out. */
export function valuesIn(record: Readonly<Record<string, unknown>>) : Map<string, unknown> {
    const values = new Map<string, unknown>();

    for (const [name, value] of Object.entries(record)) {
        if (isRecord(value)) {
            for (const [path, inner] of valuesIn(value)) {
                values.set(`${name}.${path}`, inner);
            }
        } else if (!Array.isArray(value)) {
            values.set(name, value);
        }
    }

    return values;
}

/** The part of a message a source reads: the whole, or the value at a path; undefined when it is not there. */
export function partOf(raw: unknown, path: string | undefined) : unknown {
    if (path === undefined) {
        return raw;
    }

    return isRecord(raw) ? valuesIn(raw).get(path) : undefined;
}

/** A value as tiles read it: `ON` is `on`, a list is its text. */
export function valueOf(raw: unknown) : unknown {
    if (typeof raw === 'string' && ON_OFF.test(raw)) {
        return raw.toLowerCase();
    }

    return Array.isArray(raw) ? JSON.stringify(raw) : raw;
}

/** On or off in the words the topic itself uses; `ON` and `OFF`, the commonest, while it has said neither. */
export function switchWord(isOn: boolean, current: unknown) : unknown {
    const words = ON_OFF_WORDS.find((pair) => pair.includes(current)) ?? ['ON', 'OFF'];

    return words[isOn ? 0 : 1];
}

/** A value inside JSON, as the topic's own kind: a number typed as text is a number, unless the topic holds texts. */
export function jsonValue(value: string | number | boolean, current: unknown) : unknown {
    return typeof value === 'string' && typeof current !== 'string' && NUMBER.test(value.trim()) ? Number(value) : value;
}

/** A command's message: the value itself, or inside JSON at the source's path (`{"state":"ON"}`). */
export function commandPayload(value: unknown, path: string | undefined) : Uint8Array {
    if (path === undefined) {
        return utf8Encode(typeof value === 'string' ? value : JSON.stringify(value));
    }

    let message = value;

    for (const name of path.split('.').reverse()) {
        message = { [name]: message };
    }

    return utf8Encode(JSON.stringify(message));
}

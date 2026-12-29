import type { Choice, DataSource, Driver, Host, PushAnswer, PushRequest, Reading, SourceDescription, SourceOptions, TestResult } from '@tilez/driver-sdk';

// The Webserver driver (docs/specs/data-logging.md DL-13 to DL-16): readings a device pushes to a
// Tilez Hub, which hands each request made to the connection's address to `receive`. It takes a query
// (a GET), a form or JSON (a POST or PUT); each numeric field is a value, by its name or, in JSON, its
// path ("outdoor.temperature"). Drivers for a kind of device build on it (Ambient Weather): they
// interpret its fields, and name them. It runs only on a hub: nothing pushes to a phone.

/** Fields that identify or sign the device: never kept or shown. */
const SECRET_FIELDS = new Set(['passkey', 'password', 'pass', 'pwd', 'token', 'secret', 'apikey', 'api_key']);

/** The most fields one push gives: a station sends a few dozen. */
const MAX_FIELDS = 200;

/** A JSON body's values by their path ("outdoor.temperature"), as text. */
function flatten(value: unknown, prefix: string, into: Record<string, string>) : void {
    if (typeof value === 'object' && value !== null) {
        for (const [key, item] of Object.entries(value)) {
            flatten(item, prefix === '' ? key : `${prefix}.${key}`, into);
        }

        return;
    }

    if (prefix !== '' && (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean')) {
        into[prefix] = String(value);
    }
}

/** The pairs of a query or a form, without `URLSearchParams` (the drivers' sandbox has no DOM types). */
function pairsOf(text: string) : [string, string][] {
    const decode = (part: string) : string => {
        try {
            return decodeURIComponent(part.replace(/\+/g, ' '));
        } catch {
            return part;
        }
    };

    return text.split('&').filter((pair) => pair !== '').map((pair) => {
        const equals = pair.indexOf('=');

        return equals < 0 ? [decode(pair), ''] : [decode(pair.slice(0, equals)), decode(pair.slice(equals + 1))];
    });
}

/**
 * The fields of a push, as text: its query, and its body as JSON or as a form. Those that identify
 * the device (a station's passkey, a password) are left out.
 */
export function readPush(query: string, body: string | undefined, contentType: string | undefined) : Record<string, string> {
    const fields: Record<string, string> = {};

    for (const [key, value] of pairsOf(query)) {
        fields[key] = value;
    }

    if (body !== undefined && body.trim() !== '') {
        if ((contentType ?? '').includes('json') || body.trim().startsWith('{')) {
            try {
                flatten(JSON.parse(body) as unknown, '', fields);
            } catch {
                // Not JSON after all: nothing from the body.
            }
        } else {
            for (const [key, value] of pairsOf(body)) {
                fields[key] = value;
            }
        }
    }

    const kept = Object.entries(fields).filter(([key]) => key.trim() !== '' && !SECRET_FIELDS.has(key.toLowerCase())).slice(0, MAX_FIELDS);

    return Object.fromEntries(kept);
}

/** The numeric fields of a push. */
export function numbersOf(fields: Readonly<Record<string, string>>) : Record<string, number> {
    const numbers: Record<string, number> = {};

    for (const [key, text] of Object.entries(fields)) {
        const number = text.trim() === '' ? Number.NaN : Number(text);

        if (Number.isFinite(number)) {
            numbers[key] = number;
        }
    }

    return numbers;
}

/** The field a source reads. */
const attributeOf = (options: SourceOptions) : string => (typeof options.attribute === 'string' ? options.attribute : '');

export class WebserverDriver implements Driver {
    #host!: Host;
    #sources = new Map<string, DataSource>();
    /** The latest value of each field, and when it came. */
    #values = new Map<string, { value: number; at: number }>();

    async init(_config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
    }

    register(source: DataSource) : void {
        this.#sources.set(source.id, source);
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const latest = this.#values.get(attributeOf(source));

        return latest ? [{ value: latest.value, time: latest.at }] : null;
    }

    async choices(parameter: string) : Promise<Choice[]> {
        if (parameter !== 'attribute') {
            return [];
        }

        const fields = this._inOrder([...new Set([...this._knownFields(), ...this.#values.keys()])]);

        return fields.map((field) => {
            const known = this._describe(field);
            const latest = this.#values.get(field);

            return {
                value: field,
                label: known?.name ?? field,
                ...(latest ? { detail: `${latest.value}${known?.unit ? ` ${known.unit}` : ''}` } : {}),
                gives: { kind: 'number', ...(known?.unit ? { unit: known.unit } : {}) },
            };
        });
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const unit = this._describe(attributeOf(options))?.unit;

        return { gives: { kind: 'number', ...(unit ? { unit } : {}) }, commands: [] };
    }

    async test() : Promise<TestResult> {
        return { ok: true, detail: 'Ready: the Tilez Hub takes the device’s pushes once the connection is saved there.' };
    }

    async receive(request: PushRequest) : Promise<PushAnswer> {
        const fields = readPush(request.query, request.method === 'GET' ? undefined : request.body, request.contentType);
        const values = this._interpret(fields);

        if (Object.keys(values).length === 0) {
            return { status: 400, error: 'It holds no numbers.', fields };
        }

        const at = Date.now();

        for (const [field, value] of Object.entries(values)) {
            this.#values.set(field, { value, at });
        }

        for (const source of this.#sources.values()) {
            if (Object.hasOwn(values, attributeOf(source))) {
                this.#host.notify(source);
            }
        }

        return { status: 200, fields, values };
    }

    async dispose() : Promise<void> {
        this.#sources.clear();
    }

    /** The values a push's fields give: its numbers, for a device this driver knows nothing of. */
    protected _interpret(fields: Readonly<Record<string, string>>) : Record<string, number> {
        return numbersOf(fields);
    }

    /** What a field is called and measured in, where the driver knows. */
    protected _describe(_field: string) : { name: string; unit?: string } | undefined {
        return undefined;
    }

    /** The fields it offers before any push. */
    protected _knownFields() : string[] {
        return [];
    }

    /** The fields in the order they are listed and logged. */
    protected _inOrder(fields: string[]) : string[] {
        return fields;
    }
}

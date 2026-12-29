// Prometheus's text format (version 0.0.4), as a `/metrics` page gives it: one sample per line,
// `name{label="value",…} 1.5`, with an optional timestamp after the value. Comment lines (`# HELP`,
// `# TYPE`, and ESPHome's `#TYPE`) are skipped; a line that is not a sample is left out, so one odd
// line does not lose the rest of the page.

export interface PrometheusSample {
    readonly name: string;
    readonly labels: Readonly<Record<string, string>>;
    /** NaN, Infinity and -Infinity as the page writes them (`NaN`, `+Inf`, `-Inf`). */
    readonly value: number;
    /** The value as written (`0.980`), for its decimals. */
    readonly text: string;
}

const NAME = /^[A-Za-z_:][A-Za-z0-9_:]*/;
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

const ESCAPES: Readonly<Record<string, string>> = { '\\': '\\', '"': '"', n: '\n' };

function valueOf(text: string) : number | undefined {
    switch (text) {
        case 'NaN':
            return Number.NaN;

        case '+Inf':
        case 'Inf':
            return Number.POSITIVE_INFINITY;

        case '-Inf':
            return Number.NEGATIVE_INFINITY;

        default: {
            const value = Number(text);

            return text !== '' && !Number.isNaN(value) ? value : undefined;
        }
    }
}

/** A quoted label value from `start` (its opening quote): the value and where it ends. */
function quotedAt(line: string, start: number) : { text: string; end: number } | undefined {
    if (line[start] !== '"') {
        return undefined;
    }

    let text = '';

    for (let index = start + 1; index < line.length; index++) {
        const char = line[index]!;

        if (char === '"') {
            return { text, end: index + 1 };
        }

        if (char === '\\' && index + 1 < line.length) {
            const next = line[index + 1]!;
            text += ESCAPES[next] ?? `\\${next}`;
            index++;
            continue;
        }

        text += char;
    }

    return undefined;
}

/** The labels between `{` at `start` and its `}`: the labels and where they end. */
function labelsAt(line: string, start: number) : { labels: Record<string, string>; end: number } | undefined {
    const labels: Record<string, string> = {};
    let index = start + 1;

    while (index < line.length) {
        while (line[index] === ' ' || line[index] === ',') {
            index++;
        }

        if (line[index] === '}') {
            return { labels, end: index + 1 };
        }

        const name = LABEL_NAME.exec(line.slice(index))?.[0];
        if (name === undefined) {
            return undefined;
        }

        index += name.length;

        while (line[index] === ' ') {
            index++;
        }

        if (line[index] !== '=') {
            return undefined;
        }

        index++;

        while (line[index] === ' ') {
            index++;
        }

        const quoted = quotedAt(line, index);
        if (!quoted) {
            return undefined;
        }

        labels[name] = quoted.text;
        index = quoted.end;
    }

    return undefined;
}

/** One sample line; undefined for a line that is not one. */
export function parsePrometheusLine(line: string) : PrometheusSample | undefined {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
        return undefined;
    }

    const name = NAME.exec(trimmed)?.[0];
    if (name === undefined) {
        return undefined;
    }

    let labels: Record<string, string> = {};
    let rest = trimmed.slice(name.length);

    if (rest.startsWith('{')) {
        const found = labelsAt(rest, 0);
        if (!found) {
            return undefined;
        }

        labels = found.labels;
        rest = rest.slice(found.end);
    }

    // The value, then perhaps a timestamp, which a reading here has no use for.
    const text = rest.trim().split(/\s+/)[0] ?? '';
    const value = valueOf(text);

    return value === undefined ? undefined : { name, labels, value, text };
}

/** Every sample of a page, in its order. */
export function parsePrometheus(text: string) : PrometheusSample[] {
    const samples: PrometheusSample[] = [];

    for (const line of text.split('\n')) {
        const sample = parsePrometheusLine(line);

        if (sample) {
            samples.push(sample);
        }
    }

    return samples;
}

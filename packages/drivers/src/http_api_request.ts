// An HTTP API connection's address, headers and what they may hold (docs/specs/http-api-driver.md
// HA-1 to HA-4, HA-8, HA-18): shared by the connection's schema, its form and the driver.

declare const URL: new (url: string) => { readonly hostname: string };

export const HTTP_METHODS = ['GET', 'POST', 'PUT'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** The placeholder the connection itself fills in, with its Key (HA-3). */
export const KEY_PLACEHOLDER = 'key';

const PLACEHOLDER = /\{([^{}]*)\}/g;
const PLACEHOLDER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ORIGIN = /^https?:\/\/[^/?#]+/i;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Headers that belong to the connection to the server, not to a request's sender. */
const NOT_OF_THE_USER = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'keep-alive', 'upgrade', 'te', 'trailer']);

export interface HttpHeader {
    readonly name: string;
    readonly value: string;
}

/** The placeholders in an address, each once, in order. */
export function placeholdersIn(url: string) : string[] {
    return [...new Set([...url.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''))];
}

/** What is wrong with an address; undefined when nothing is. */
export function urlProblem(url: string) : string | undefined {
    const origin = ORIGIN.exec(url)?.[0];

    if (origin === undefined) {
        return 'The address must start with http:// or https://';
    }
    if (/[{}]/.test(origin)) {
        return "The server's name can't have a placeholder: only what comes after it";
    }
    if (origin.includes('@')) {
        return "Leave the username and password out of the address: use a header";
    }

    try {
        new URL(origin);
    } catch {
        return `${origin} is not an address`;
    }

    if (/[{}]/.test(url.replace(PLACEHOLDER, ''))) {
        return 'A placeholder is a name between { and }';
    }

    const wrong = placeholdersIn(url).find((name) => !PLACEHOLDER_NAME.test(name));

    return wrong === undefined ? undefined : `{${wrong}} is not a placeholder: use letters, digits and _`;
}

/** A placeholder as a field's title: `sub_location` is "Sub location". */
export function placeholderTitle(name: string) : string {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_+/g, ' ').trim().toLowerCase();

    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The address with its placeholders filled in, each encoded, so that it stays within its place (HA-8). Throws when one is missing. */
export function filledUrl(url: string, values: Readonly<Record<string, unknown>>) : string {
    return url.replace(PLACEHOLDER, (_whole, name: string) => {
        const given = Object.hasOwn(values, name) ? values[name] : undefined;
        const value = typeof given === 'string' || typeof given === 'number' ? String(given).trim() : '';

        if (value === '') {
            throw new Error(name === KEY_PLACEHOLDER ? 'the connection has no Key for the {key} in its address' : `fill in ${placeholderTitle(name)} first`);
        }
        if (value === '.' || value === '..') {
            throw new Error(`${placeholderTitle(name)} can't be ${value}`);
        }

        return encodeURIComponent(value);
    });
}

/** The headers as they are kept: a line each, `Name: value`. */
export function parseHeaders(text: string) : HttpHeader[] {
    return text
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
            const colon = line.indexOf(':');

            return colon < 0 ? { name: line.trim(), value: '' } : { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() };
        });
}

export function formatHeaders(headers: readonly HttpHeader[]) : string {
    // A line break in a value would start another header.
    return headers.map(({ name, value }) => `${name.replace(/[\r\n:]+/g, '').trim()}: ${value.replace(/[\r\n]+/g, ' ').trim()}`).join('\n');
}

/** What is wrong with the headers; undefined when nothing is. */
export function headersProblem(text: string) : string | undefined {
    const seen = new Set<string>();

    for (const { name, value } of parseHeaders(text)) {
        const lower = name.toLowerCase();

        if (name === '') {
            return 'A header needs a name';
        }
        if (!HEADER_NAME.test(name)) {
            return `"${name}" is not a header's name`;
        }
        if (NOT_OF_THE_USER.has(lower)) {
            return `${name} can't be set: Tilez sends it itself`;
        }
        if (value === '') {
            return `${name} needs a value`;
        }
        if (seen.has(lower)) {
            return `${name} is there twice`;
        }

        seen.add(lower);
    }

    return undefined;
}

/** The methods a connection lets tiles use (HA-4): GET unless it is off, the others when they are on. */
export function allowedMethods(config: Readonly<Record<string, unknown>>) : HttpMethod[] {
    return HTTP_METHODS.filter((method) => (method === 'GET' ? config.get !== false : config[method.toLowerCase()] === true));
}

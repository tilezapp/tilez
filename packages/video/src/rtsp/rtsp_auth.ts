import { md5, sha256, toHex, utf8Encode } from '@tilez/util';

// A camera's sign-in, from the user and password in its address: Basic (RFC 7617) and Digest
// (RFC 2617, RFC 7616), as RTSP 1.0 uses them (RFC 2326 §11). Digest is computed here, for each
// request, since its answer depends on the method and the address.

export interface Credentials {
    readonly username: string;
    readonly password: string;
}

/** A `WWW-Authenticate` challenge: its scheme (lower case) and its parameters (names lower case). */
export interface Challenge {
    readonly scheme: string;
    readonly params: Readonly<Record<string, string>>;
}

const DIGEST_ALGORITHMS: Readonly<Record<string, (text: string) => string>> = {
    'md5': (text) => toHex(md5(text)),
    'sha-256': (text) => toHex(sha256(text)),
};

/** The challenges of a `WWW-Authenticate` header's values; one value may hold several. */
export function parseChallenges(values: readonly string[]) : Challenge[] {
    const challenges: Challenge[] = [];
    for (const value of values) {
        // A scheme is a word not followed by "="; the parameters after it, up to the next scheme, are its.
        const token = /\s*,?\s*([A-Za-z0-9!#$%&'*+.^_`|~-]+)(?:\s*=\s*("(?:[^"\\]|\\.)*"|[^\s,]*))?/gy;
        let current: { scheme: string; params: Record<string, string> } | undefined;
        for (let match = token.exec(value); match && match[0] !== ''; match = token.exec(value)) {
            const [, name = '', raw] = match;
            if (raw === undefined) {
                current = { scheme: name.toLowerCase(), params: {} };
                challenges.push(current);
            } else if (current) {
                current.params[name.toLowerCase()] = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
            }
        }
    }

    return challenges;
}

/** Whether this client can answer a Digest challenge: a known algorithm, and a qop it can give, or none. */
export function canAnswerDigest(challenge: Challenge) : boolean {
    const algorithm = (challenge.params.algorithm ?? 'MD5').toLowerCase().replace(/-sess$/, '');
    const qops = qopsOf(challenge);

    return challenge.scheme === 'digest' && challenge.params.nonce !== undefined && DIGEST_ALGORITHMS[algorithm] !== undefined && (qops.length === 0 || qops.includes('auth'));
}

const qopsOf = (challenge: Challenge) : string[] => (challenge.params.qop ?? '').split(',').map((each) => each.trim().toLowerCase()).filter((each) => each !== '');

/** `Basic <base64 of user:password>`, the text as UTF-8. */
export function basicAuthorization({ username, password }: Credentials) : string {
    // btoa takes one character per byte, so the credentials go through UTF-8 first.
    return `Basic ${btoa(String.fromCharCode(...utf8Encode(`${username}:${password}`)))}`;
}

const quoted = (text: string) : string => `"${text.replace(/(["\\])/g, '\\$1')}"`;

/**
 * The `Authorization` value for one request answering a Digest challenge (one `canAnswerDigest`
 * takes). `nc` counts the requests made with this nonce, from 1; `cnonce` is the client's own nonce.
 */
export function digestAuthorization(options: {
    readonly credentials: Credentials;
    readonly challenge: Challenge;
    readonly method: string;
    readonly uri: string;
    readonly nc: number;
    readonly cnonce: string;
}) : string {
    const { credentials, challenge, method, uri, cnonce } = options;
    const { realm = '', nonce = '', opaque, algorithm } = challenge.params;
    const name = (algorithm ?? 'MD5').toLowerCase();
    const hash = DIGEST_ALGORITHMS[name.replace(/-sess$/, '')];
    if (!hash) {
        throw new Error(`the Digest algorithm ${algorithm} is not supported`);
    }

    const nc = options.nc.toString(16).padStart(8, '0');
    let ha1 = hash(`${credentials.username}:${realm}:${credentials.password}`);
    if (name.endsWith('-sess')) {
        ha1 = hash(`${ha1}:${nonce}:${cnonce}`);
    }
    const ha2 = hash(`${method}:${uri}`);
    const hasQop = qopsOf(challenge).includes('auth');
    const response = hasQop ? hash(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`) : hash(`${ha1}:${nonce}:${ha2}`);

    const parts = [
        `username=${quoted(credentials.username)}`,
        `realm=${quoted(realm)}`,
        `nonce=${quoted(nonce)}`,
        `uri=${quoted(uri)}`,
        `response=${quoted(response)}`,
    ];
    if (algorithm !== undefined) {
        parts.push(`algorithm=${algorithm}`);
    }
    if (opaque !== undefined) {
        parts.push(`opaque=${quoted(opaque)}`);
    }
    if (hasQop) {
        parts.push('qop=auth', `nc=${nc}`, `cnonce=${quoted(cnonce)}`);
    }

    return `Digest ${parts.join(', ')}`;
}

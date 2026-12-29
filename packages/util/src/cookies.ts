// Cookies by hand, for a driver's login across several requests: no host keeps a cookie jar.

/**
 * The cookies a response sets, from its `set-cookie` header (several may come joined by commas).
 * Not for a request's `cookie` header, whose cookies are joined by semicolons: `requestCookie`.
 */
export function cookiesOf(header: string | undefined) : Record<string, string> {
    const cookies: Record<string, string> = {};
    for (const match of (header ?? '').matchAll(/(?:^|,\s*)([^=;,\s]+)=([^;,]*)/g)) {
        const [, name, value] = match;
        if (name && !/^(expires|path|domain|max-age|samesite)$/i.test(name)) {
            cookies[name] = value ?? '';
        }
    }

    return cookies;
}

/** A cookie of a request, from its `cookie` header (`a=1; b=2`); undefined when it has none of that name. */
export function requestCookie(header: string | undefined, name: string) : string | undefined {
    for (const part of (header ?? '').split(';')) {
        const separator = part.indexOf('=');

        if (separator > 0 && part.slice(0, separator).trim() === name) {
            return part.slice(separator + 1).trim();
        }
    }

    return undefined;
}

/** A `cookie` request header of `cookies`; empty when there are none. */
export const cookieHeader = (cookies: Readonly<Record<string, string>>) : string => Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');

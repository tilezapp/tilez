// The session cookie a paired browser sends: its token, which page scripts cannot read (HttpOnly),
// which is only sent over HTTPS (Secure; browsers treat localhost as secure too) and never with a
// request another site starts (SameSite=Strict).

const COOKIE = 'casa_session';
/** Ten years: a paired browser stays paired until it is revoked. */
const MAX_AGE_SECONDS = 10 * 365 * 24 * 60 * 60;

export function readSessionToken(cookieHeader: string | undefined) : string | undefined {
    for (const part of (cookieHeader ?? '').split(';')) {
        const [name, ...value] = part.trim().split('=');
        if (name === COOKIE) {
            const token = value.join('=');

            return /^[A-Za-z0-9_-]{20,100}$/.test(token) ? token : undefined;
        }
    }

    return undefined;
}

export function sessionCookie(token: string) : string {
    return `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearedSessionCookie() : string {
    return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

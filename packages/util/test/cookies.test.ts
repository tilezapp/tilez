import { describe, expect, it } from 'vitest';
import { cookieHeader, cookiesOf, requestCookie } from '../src/cookies.ts';

describe('cookies', () => {
    it('reads the cookies of a set-cookie header, joined by commas, dates and attributes left out', () => {
        expect(cookiesOf('gmid=gm1; Path=/; Expires=Thu, 01-Jan-2027 00:00:00 GMT, ucid=uc1; Path=/; HttpOnly')).toEqual({ gmid: 'gm1', ucid: 'uc1' });
        expect(cookiesOf('AUTH_SESSION_ID=abc.node1; Version=1; Path=/auth/realms/bulex-b2c/; SameSite=None; Secure; HttpOnly, KC_RESTART=eyJh; Version=1')).toEqual({ AUTH_SESSION_ID: 'abc.node1', KC_RESTART: 'eyJh' });
        expect(cookiesOf(undefined)).toEqual({});
    });

    it('reads a cookie of a request, wherever it is in the header', () => {
        expect(requestCookie('casa_account=abc', 'casa_account')).toBe('abc');
        expect(requestCookie('casa_session=xyz; casa_account=abc; other=1', 'casa_account')).toBe('abc');
        expect(requestCookie('casa_account_old=1;casa_account=abc', 'casa_account')).toBe('abc');
        expect(requestCookie('casa_session=xyz', 'casa_account')).toBeUndefined();
        expect(requestCookie(undefined, 'casa_account')).toBeUndefined();
    });

    it('writes a cookie header', () => {
        expect(cookieHeader({ one: '1', two: '2' })).toBe('one=1; two=2');
        expect(cookieHeader({})).toBe('');
    });
});

import { describe, expect, it } from 'vitest';
import { clearedSessionCookie, readSessionToken, sessionCookie } from '../../src/service/session.ts';

describe('session cookie', () => {
    const token = 'A'.repeat(43);

    it('is read from among other cookies, and only when it looks like a token', () => {
        expect(readSessionToken(`theme=dark; casa_session=${token}; other=1`)).toBe(token);
        expect(readSessionToken('casa_session=short')).toBeUndefined();
        expect(readSessionToken('casa_session=<script>xxxxxxxxxxxxxxxxxx')).toBeUndefined();
        expect(readSessionToken(undefined)).toBeUndefined();
    });

    it('is out of reach of page scripts and other sites', () => {
        for (const cookie of [sessionCookie(token), clearedSessionCookie()]) {
            expect(cookie).toContain('HttpOnly');
            expect(cookie).toContain('Secure');
            expect(cookie).toContain('SameSite=Strict');
        }
        expect(clearedSessionCookie()).toContain('Max-Age=0');
    });
});

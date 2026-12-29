import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canAnswerDigest, digestAuthorization, parseChallenges, type Challenge } from '../../src/rtsp/rtsp_auth.ts';

const paramsOf = (authorization: string) : Record<string, string> => parseChallenges([authorization])[0]!.params;
const md5 = (text: string) : string => createHash('md5').update(text).digest('hex');

describe('parseChallenges', () => {
    it('reads each challenge with its parameters, quoted or not', () => {
        expect(parseChallenges(['Digest realm="Login to 4L0C2B0PAZ", nonce="a7f3\\"x", algorithm=MD5, stale=FALSE', 'Basic realm="cam"'])).toEqual([
            { scheme: 'digest', params: { realm: 'Login to 4L0C2B0PAZ', nonce: 'a7f3"x', algorithm: 'MD5', stale: 'FALSE' } },
            { scheme: 'basic', params: { realm: 'cam' } },
        ]);
    });

    it('splits a value that holds two challenges', () => {
        expect(parseChallenges(['Basic realm="a", Digest realm="b", nonce="1"']).map((challenge) => challenge.scheme)).toEqual(['basic', 'digest']);
    });
});

describe('canAnswerDigest', () => {
    const digest = (params: Record<string, string>) : Challenge => ({ scheme: 'digest', params: { nonce: '1', ...params } });

    it('takes MD5 and SHA-256, also -sess, with qop auth or none', () => {
        expect(canAnswerDigest(digest({}))).toBe(true);
        expect(canAnswerDigest(digest({ algorithm: 'MD5-sess', qop: 'auth,auth-int' }))).toBe(true);
        expect(canAnswerDigest(digest({ algorithm: 'SHA-256' }))).toBe(true);
    });

    it('not another algorithm, only auth-int, or no nonce', () => {
        expect(canAnswerDigest(digest({ algorithm: 'SHA-512-256' }))).toBe(false);
        expect(canAnswerDigest(digest({ qop: 'auth-int' }))).toBe(false);
        expect(canAnswerDigest({ scheme: 'digest', params: {} })).toBe(false);
    });
});

describe('digestAuthorization', () => {
    it('gives the example of RFC 2617 §3.5', () => {
        const value = digestAuthorization({
            credentials: { username: 'Mufasa', password: 'Circle Of Life' },
            challenge: parseChallenges(['Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"'])[0]!,
            method: 'GET',
            uri: '/dir/index.html',
            nc: 1,
            cnonce: '0a4f113b',
        });

        expect(value).toBe(
            'Digest username="Mufasa", realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/dir/index.html", ' +
                'response="6629fae49393a05397450978507c4ef1", opaque="5ccc069c403ebaf9f0171e9517f40e41", qop=auth, nc=00000001, cnonce="0a4f113b"',
        );
    });

    it('gives the examples of RFC 7616 §3.9.1, MD5 and SHA-256', () => {
        const answer = (algorithm: string) : string => paramsOf(digestAuthorization({
            credentials: { username: 'Mufasa', password: 'Circle of Life' },
            challenge: parseChallenges([`Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=${algorithm}, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"`])[0]!,
            method: 'GET',
            uri: '/dir/index.html',
            nc: 1,
            cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ',
        })).response!;

        expect(answer('MD5')).toBe('8ca523f5e9506fed4657c9700eebdbec');
        expect(answer('SHA-256')).toBe('753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1');
    });

    it('answers a challenge without qop as RFC 2069 does, and MD5-sess with the cnonce', () => {
        const options = { credentials: { username: 'admin', password: 'p@ss' }, method: 'DESCRIBE', uri: 'rtsp://cam/x', nc: 3, cnonce: 'c1' };
        const ha1 = md5('admin:cam:p@ss');
        const ha2 = md5('DESCRIBE:rtsp://cam/x');

        const plain = paramsOf(digestAuthorization({ ...options, challenge: { scheme: 'digest', params: { realm: 'cam', nonce: 'n1' } } }));
        expect(plain.response).toBe(md5(`${ha1}:n1:${ha2}`));
        expect(plain).not.toHaveProperty('qop');
        expect(plain).not.toHaveProperty('algorithm');

        const sess = paramsOf(digestAuthorization({ ...options, challenge: { scheme: 'digest', params: { realm: 'cam', nonce: 'n1', qop: 'auth', algorithm: 'MD5-sess' } } }));
        expect(sess.response).toBe(md5(`${md5(`${ha1}:n1:c1`)}:n1:00000003:c1:auth:${ha2}`));
        expect(sess).toMatchObject({ algorithm: 'MD5-sess', nc: '00000003', cnonce: 'c1', qop: 'auth' });
    });
});

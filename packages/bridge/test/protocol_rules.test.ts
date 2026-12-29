import { describe, expect, it } from 'vitest';
import { isValidStoragePath, isValidStoragePrefix } from '../src/protocol.ts';
import { redactCredentials } from '../src/redact.ts';

describe('storage paths', () => {
    it('accepts relative paths of plain segments', () => {
        for (const path of ['dashboard.json', 'drivers/hubitat/state.json', '.casa', 'a-b_c.1']) {
            expect(isValidStoragePath(path), path).toBe(true);
        }
    });

    it('refuses anything that could leave the root or is ambiguous', () => {
        for (const path of ['', '.', '..', '../x', 'a/../b', 'a/./b', '/abs', 'a/', 'a//b', 'a\\b', 'C:x', 'a b', 'ä', 'x'.repeat(256)]) {
            expect(isValidStoragePath(path), path).toBe(false);
        }
    });

    it('accepts an empty prefix and prefixes ending in a slash', () => {
        expect(isValidStoragePrefix('')).toBe(true);
        expect(isValidStoragePrefix('drivers/')).toBe(true);
        expect(isValidStoragePrefix('../')).toBe(false);
    });
});

describe('redactCredentials', () => {
    it('masks credentials in URLs, headers and query strings', () => {
        expect(redactCredentials('Request cannot be constructed from a URL that includes credentials: http://smile:pw123@10.0.0.3/core')).toBe(
            'Request cannot be constructed from a URL that includes credentials: http://***@10.0.0.3/core',
        );
        expect(redactCredentials('Authorization: Basic c21pbGU6cHcxMjM=')).toBe('Authorization: ***');
        expect(redactCredentials('{"Authorization":"Token AMGEld=="}')).toBe('{"Authorization":"***"}');
        expect(redactCredentials('header Bearer abc.def-ghi')).toBe('header Bearer ***');
        expect(redactCredentials('GET /apps/api/devices?access_token=1234-abcd&x=1')).toBe('GET /apps/api/devices?access_token=***&x=1');
    });

    it('leaves ordinary text alone', () => {
        expect(redactCredentials('connect ECONNREFUSED 127.0.0.1:80')).toBe('connect ECONNREFUSED 127.0.0.1:80');
        expect(redactCredentials('rtsp://192.168.1.1:7447/stream')).toBe('rtsp://192.168.1.1:7447/stream');
        expect(redactCredentials('Home Assistant refused the token: make an access token in your profile')).toBe('Home Assistant refused the token: make an access token in your profile');
        expect(redactCredentials('websocket: the token was refused')).toBe('websocket: the token was refused');
    });

    it('masks a credential after a scheme however it is written, also one of letters only', () => {
        expect(redactCredentials('token abcdefghijklmnopq')).toBe('token ***');
        expect(redactCredentials('Bearer Abc')).toBe('Bearer ***');
        expect(redactCredentials('basic dXNlcjpwYXNz')).toBe('basic ***');
    });
});

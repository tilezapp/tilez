import { describe, expect, it } from 'vitest';
import { parseRtspUrl, resolveControlUrl } from '../../src/rtsp/rtsp_url.ts';

describe('parseRtspUrl', () => {
    it('reads host, port and path', () => {
        expect(parseRtspUrl('rtsp://10.0.0.5:7447/abc?x=1')).toEqual({
            host: '10.0.0.5',
            port: 7447,
            requestUrl: 'rtsp://10.0.0.5:7447/abc?x=1',
        });
    });

    it('uses port 554 by default', () => {
        expect(parseRtspUrl('RTSP://camera.lan')).toMatchObject({ host: 'camera.lan', port: 554 });
    });

    it('takes the credentials out of the request URL', () => {
        expect(parseRtspUrl('rtsp://admin:p%40ss%3Aword@cam/stream1')).toEqual({
            host: 'cam',
            port: 554,
            username: 'admin',
            password: 'p@ss:word',
            requestUrl: 'rtsp://cam/stream1',
        });
    });

    it('removes the brackets of an IPv6 host for the socket only', () => {
        expect(parseRtspUrl('rtsp://[fe80::1]:8554/live')).toMatchObject({
            host: 'fe80::1',
            port: 8554,
            requestUrl: 'rtsp://[fe80::1]:8554/live',
        });
    });

    it('rejects other schemes and bad ports', () => {
        expect(() => parseRtspUrl('http://cam/stream')).toThrow();
        expect(() => parseRtspUrl('rtsps://cam/stream')).toThrow();
        expect(() => parseRtspUrl('rtsp://cam:70000/stream')).toThrow();
    });
});

describe('resolveControlUrl', () => {
    it('appends a relative control to the base', () => {
        expect(resolveControlUrl('rtsp://cam/s/', 'trackID=2')).toBe('rtsp://cam/s/trackID=2');
        expect(resolveControlUrl('rtsp://cam/s', 'trackID=2')).toBe('rtsp://cam/s/trackID=2');
    });

    it('keeps an absolute control and maps * to the base', () => {
        expect(resolveControlUrl('rtsp://cam/s/', 'rtsp://cam/other/track1')).toBe('rtsp://cam/other/track1');
        expect(resolveControlUrl('rtsp://cam/s/', '*')).toBe('rtsp://cam/s/');
        expect(resolveControlUrl('rtsp://cam/s/', undefined)).toBe('rtsp://cam/s/');
    });
});

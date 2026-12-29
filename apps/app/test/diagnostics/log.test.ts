import { describe, expect, it } from 'vitest';
import { captureConsole, createLog, redact, type ConsoleLike } from '../../src/diagnostics/log.ts';

describe('the log', () => {
    it('keeps the newest entries, numbered across the run', () => {
        const log = createLog(3);
        for (const message of ['a', 'b', 'c', 'd']) {
            log.write('info', message);
        }

        expect(log.entries().map((entry) => [entry.seq, entry.message])).toEqual([[2, 'b'], [3, 'c'], [4, 'd']]);
    });

    it('masks what the bridge recognizes and the dashboard\'s credentials as entries are written', () => {
        const log = createLog();
        log.setSecrets(['s3cret-password', 'abc', 'rtsp://10.0.0.9:7447/streamkey', 'streamkey']);
        log.write('warn', 'anna: GET http://smile:s3cret-password@10.0.0.3/core with Authorization: Basic c21pbGU6eA== failed');
        log.write('info', 'Driveway: connecting rtsp://10.0.0.9:7447/streamkey');
        log.write('info', 'hub: devices/all?access_token=1234-5678 answered 200; abc stays (too short to mask)');

        expect(log.entries().map((entry) => entry.message)).toEqual([
            'anna: GET http://***@10.0.0.3/core with Authorization: *** failed',
            'Driveway: connecting ***',
            'hub: devices/all?access_token=*** answered 200; abc stays (too short to mask)',
        ]);
        expect(redact('the key streamkey alone', ['streamkey'])).toBe('the key *** alone');
    });

    it('copies the console into the log, and still writes to the console', () => {
        const log = createLog();
        const written: string[] = [];
        const target: ConsoleLike = {
            info: (...args) => written.push(`info ${args.join(' ')}`),
            warn: (...args) => written.push(`warn ${args.join(' ')}`),
            error: (...args) => written.push(`error ${args.join(' ')}`),
        };
        captureConsole(log, target);

        target.warn('connection p1:', 'timed out');
        target.error('stream failed', new TypeError('no decoder'), { code: 3 });

        expect(written).toEqual(['warn connection p1: timed out', 'error stream failed TypeError: no decoder [object Object]']);
        expect(log.entries().map((entry) => `${entry.level} ${entry.message}`)).toEqual([
            'warn connection p1: timed out',
            'error stream failed TypeError: no decoder {"code":3}',
        ]);
    });
});

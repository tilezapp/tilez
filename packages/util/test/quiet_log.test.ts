import { describe, expect, it } from 'vitest';
import { quietLog } from '../src/quiet_log.ts';

describe('quietLog', () => {
    it('writes a line again only once its window has passed', () => {
        let time = 0;
        const lines: string[] = [];
        const log = quietLog((line) => lines.push(line), { windowMs: 60_000, now: () => time });

        log('failed: refused');
        log('again in 1 s');
        time = 30_000;
        log('failed: refused');
        log('again in 2 s');
        time = 60_000;
        log('failed: refused');

        expect(lines).toEqual(['failed: refused', 'again in 1 s', 'again in 2 s', 'failed: refused']);
    });
});

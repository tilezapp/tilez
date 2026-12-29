import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renameFileSync } from '../../src/service/files.ts';

const failing = (code: string) : Error => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

describe('renaming a store\'s file over the old one', () => {
    let dir: string | undefined;

    afterEach(() => {
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
        dir = undefined;
    });

    it('renames, over a file that is there', () => {
        dir = mkdtempSync(join(os.tmpdir(), 'casa-files-'));
        const file = join(dir, 'clients.json');
        writeFileSync(file, 'one\n');
        writeFileSync(`${file}~1`, 'two\n');

        renameFileSync(`${file}~1`, file);

        expect(readFileSync(file, 'utf8')).toBe('two\n');
        expect(existsSync(`${file}~1`)).toBe(false);
    });

    it('tries a rename again while Windows refuses it for a moment (EPERM, EACCES, EBUSY)', () => {
        for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
            let tries = 0;
            renameFileSync('a', 'b', () => {
                tries++;
                if (tries < 3) {
                    throw failing(code);
                }
            });

            expect(tries).toBe(3);
        }
    });

    it('throws any other error at once, and one that lasts after trying for a while', () => {
        let tries = 0;
        expect(() => renameFileSync('a', 'b', () => {
            tries++;
            throw failing('ENOENT');
        })).toThrow('ENOENT');
        expect(tries).toBe(1);

        const started = Date.now();
        expect(() => renameFileSync('a', 'b', () => {
            throw failing('EPERM');
        })).toThrow('EPERM');
        expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
        expect(Date.now() - started).toBeLessThan(4000);
    });
});

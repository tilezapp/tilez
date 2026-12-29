import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudPagesFile } from '../../vite/cloud_pages.ts';

describe('the pages of Tilez Cloud in a build', () => {
    let folder = '';
    let file = '';

    beforeEach(() => {
        folder = mkdtempSync(path.join(tmpdir(), 'casa-cloud-pages-'));
        file = path.join(folder, 'cloud_pages.tsx');
    });

    afterEach(() => {
        rmSync(folder, { recursive: true, force: true });
    });

    it('are left out unless asked for, also where they are', () => {
        writeFileSync(file, '');

        expect(cloudPagesFile(undefined, file)).toBeUndefined();
        expect(cloudPagesFile('', file)).toBeUndefined();
        expect(cloudPagesFile('off', file)).toBeUndefined();
        expect(cloudPagesFile('on', file)).toBe(file);
    });

    it('stop a build that asks for them where they are not, and a setting that is neither', () => {
        expect(() => cloudPagesFile('on', file)).toThrow('Tilez Cloud\'s pages are not there');
        expect(() => cloudPagesFile('yes', file)).toThrow('CASA_CLOUD_PAGES is "on", "off" or not set');
    });
});

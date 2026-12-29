import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proIconsFolder } from '../../vite/icon_set.ts';

describe('the icons a build draws with', () => {
    let folder = '';

    beforeEach(() => {
        folder = mkdtempSync(path.join(tmpdir(), 'casa-icons-'));
    });

    afterEach(() => {
        rmSync(folder, { recursive: true, force: true });
    });

    const add = (style: string) : void => writeFileSync(path.join(folder, `${style}_icons.json`), '{}');

    it('are the free ones without the Pro files, or with only one of them', () => {
        expect(proIconsFolder(undefined, folder)).toBeUndefined();
        expect(proIconsFolder('', folder)).toBeUndefined();

        add('regular');
        expect(proIconsFolder(undefined, folder)).toBeUndefined();
    });

    it('are the Pro ones where they are, unless the free ones are asked for', () => {
        add('regular');
        add('light');

        expect(proIconsFolder(undefined, folder)).toBe(folder);
        expect(proIconsFolder('pro', folder)).toBe(folder);
        expect(proIconsFolder('free', folder)).toBeUndefined();
    });

    it('stop a release without the Pro files, and a setting that is neither', () => {
        add('regular');

        expect(() => proIconsFolder('pro', folder)).toThrow('the Font Awesome Pro icons are not in');
        expect(() => proIconsFolder('Pro', folder)).toThrow('CASA_ICONS is "pro", "free" or not set');
    });
});

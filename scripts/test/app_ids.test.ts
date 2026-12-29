import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appIds } from '../app_ids.mjs';

// The app's IDs (apps/app_ids.xcconfig): the public code's, or the official ones where they are.

let root = '';

function write(name: string, text: string) : void {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
}

beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'app-ids-'));
    write('apps/app_ids.xcconfig', '// CASA_APP_ID = not.this\nCASA_APP_ID = a.public.one // the app\nCASA_DESKTOP_APP_ID=a.public.desktop\nCASA_APPLE_TEAM =\nCASA_MAKER =\n#include? "../private/app_ids.xcconfig"\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the app\'s IDs', () => {
    it('are the public code\'s without the private file', () => {
        expect(appIds({ root, wanted: undefined })).toEqual({ app: 'a.public.one', desktop: 'a.public.desktop', maker: undefined });
    });

    it('are the official ones where that file is, each one it names', () => {
        write('private/app_ids.xcconfig', 'CASA_APP_ID = the.official.one\r\nCASA_MAKER = A Company BV\r\n');

        expect(appIds({ root, wanted: 'official' })).toEqual({ app: 'the.official.one', desktop: 'a.public.desktop', maker: 'A Company BV' });
        expect(appIds({ root, wanted: undefined }).app).toBe('the.official.one');
    });

    it('stop an official build that does not have them', () => {
        expect(() => appIds({ root, wanted: 'official' })).toThrow('is not there');
        expect(() => appIds({ root, wanted: 'offical' })).toThrow('not "offical"');
    });
});

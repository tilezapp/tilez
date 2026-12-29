import { describe, expect, it } from 'vitest';
import { TILE_OPTIONS_SCHEMAS } from '@tilez/model';
import { innermostIssue } from '../../src/editing/schema_issues.ts';

// What the tile dialog says is wrong ("Not finished: …"), where the options are a union.

describe('the issue a form tells', () => {
    const told = (options: unknown) : { path: readonly PropertyKey[]; message: string } | undefined => {
        const issue = TILE_OPTIONS_SCHEMAS.video.safeParse(options).error?.issues[0];

        return issue ? { path: innermostIssue(issue).path, message: innermostIssue(issue).message } : undefined;
    };

    it('is that of the alternative the options were meant for, not the union\'s "Invalid input"', () => {
        expect(told({ url: '10.0.0.9:7447/stream' })).toEqual({ path: ['url'], message: 'a URL like rtsp://camera/stream' });
        expect(told({ url: ' rtsp://10.0.0.9:7447/stream' })).toEqual({ path: ['url'], message: 'a URL like rtsp://camera/stream' });
        expect(told({ url: 'rtsp://10.0.0.9:7447/\nstream' })).toEqual({ path: ['url'], message: 'a URL like rtsp://camera/stream' });
    });

    it('stays the union\'s where no alternative has all the keys', () => {
        expect(told({ url: 'rtsp://camera/stream', source: 'primary' })?.message).toBe('Invalid input');
    });

    it('is the issue itself outside a union', () => {
        expect(innermostIssue({ path: ['size'], message: 'too big', code: 'too_big' })).toEqual({ path: ['size'], message: 'too big', code: 'too_big' });
    });
});

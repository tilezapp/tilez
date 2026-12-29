import { describe, expect, it } from 'vitest';
import { notesSince, plainVersion } from '../../src/admin/hub_update_notes.ts';

// What changed, for a hub update (hub-updates.md HU-9).

describe('a hub update\'s notes', () => {
    const notes = [
        { version: '1.0.4.11152', items: ['**New:** c'] },
        { version: '1.0.4.11141', items: ['**Fixed:** b'] },
        { version: '1.0.4.11132', items: ['**New:** a'] },
    ];

    it('are those newer than the version that runs, newest first', () => {
        expect(notesSince(notes, '1.0.4.11141+abc1234').map((note) => note.version)).toEqual(['1.0.4.11152']);
        expect(notesSince(notes, '1.0.4.11152+def5678')).toEqual([]);
    });

    it('take the changes since the last version number always: a hub that runs that number has not got them', () => {
        const withUnreleased = [{ version: 'Unreleased', items: ['**New:** d'] }, ...notes];

        expect(notesSince(withUnreleased, '1.0.4.11152+def5678').map((note) => note.version)).toEqual(['Unreleased']);
        expect(notesSince(withUnreleased, '1.0.4.11141+abc1234').map((note) => note.version)).toEqual(['Unreleased', '1.0.4.11152']);
    });

    it('are all of them for a version the release does not name (an older release)', () => {
        expect(notesSince(notes, '1.0.3.11131+0123456')).toHaveLength(3);
    });

    it('name versions without the commit', () => {
        expect(plainVersion('1.0.4.11140+abc1234')).toBe('1.0.4.11140');
        expect(plainVersion('1.0.4.11140')).toBe('1.0.4.11140');
    });
});

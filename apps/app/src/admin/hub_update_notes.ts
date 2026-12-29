import type { HubReleaseNote } from '../data/casa_server.ts';

// What changed, for a hub update on its admin page (docs/specs/hub-updates.md HU-9): the release's notes,
// newest first, of the versions newer than the one that runs.

/** A version without its commit: 1.0.4.11140+abc1234 is 1.0.4.11140, as the notes name it. */
export const plainVersion = (version: string) : string => version.split('+')[0] ?? version;

/**
 * The notes newer than the running version: the list is newest first, so those before it; all of them
 * where it is not among them. `Unreleased`, the changes since the release's last version number, are
 * always among them: a hub that runs that number has not got them.
 */
export function notesSince(notes: readonly HubReleaseNote[], running: string) : HubReleaseNote[] {
    const at = notes.findIndex((note) => note.version === plainVersion(running));
    const newer = at < 0 ? [...notes] : notes.slice(0, at);

    return [...notes.filter((note) => note.version === 'Unreleased' && !newer.includes(note)), ...newer].sort((a, b) => notes.indexOf(a) - notes.indexOf(b));
}

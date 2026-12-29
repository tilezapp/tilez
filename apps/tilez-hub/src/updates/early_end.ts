// What the hub's launcher does when the server ends by itself in its first minute
// (docs/specs/hub-updates.md HU-8): a release on trial is given up at once, as it may never have
// worked here; a release that was kept only when it ends early this many times in a row, so that a
// start that fails once for a reason of the moment (the port still held after a restart, a slow disk
// after a power cut) does not give up a release that works. A run of a minute or more ends the count.

/** How long a server must run before its end is not taken as its failure. */
export const EARLY_END_MS = 60_000;

/** How many early ends in a row give up a release that was kept. */
export const EARLY_ENDS_TO_GIVE_UP = 3;

/** A kept release's early ends in a row, kept across the launcher's restarts. */
export interface EarlyEnds {
    readonly build: number;
    readonly count: number;
}

/** How the server ended. */
export interface ServerEnd {
    /** The downloaded release that ran; undefined: the image's own. */
    readonly build: number | undefined;
    /** It ran on trial: its first start after an update. */
    readonly isTrial: boolean;
    readonly ranMs: number;
}

export interface EndDecision {
    /** Why the release is given up; undefined: it is not. */
    readonly giveUp: string | undefined;
    /** The early ends to keep counting; undefined: none. */
    readonly earlyEnds: EarlyEnds | undefined;
}

/** What to do about a server that ended by itself, given the early ends counted before. */
export function afterEnd(end: ServerEnd, counted: EarlyEnds | undefined) : EndDecision {
    if (end.build === undefined || end.ranMs >= EARLY_END_MS) {
        return { giveUp: undefined, earlyEnds: undefined };
    }

    if (end.isTrial) {
        return { giveUp: 'it ended in its first minute', earlyEnds: undefined };
    }

    const count = (counted?.build === end.build ? counted.count : 0) + 1;

    if (count >= EARLY_ENDS_TO_GIVE_UP) {
        return { giveUp: `it ended in its first minute ${count} times in a row`, earlyEnds: undefined };
    }

    return { giveUp: undefined, earlyEnds: { build: end.build, count } };
}

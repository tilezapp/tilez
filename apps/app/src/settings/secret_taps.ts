// Counts quick taps in a row, for a hidden switch (docs/specs/settings.md DI-4): the app's version
// tapped 9 times shows or hides Diagnostics. A pause longer than TAP_GAP_MS starts the count again.

export const SECRET_TAPS = 9;
export const TAP_GAP_MS = 1500;

export interface TapCount {
    readonly count: number;
    readonly at: number;
}

export const NO_TAPS: TapCount = { count: 0, at: 0 };

/** The count after a tap at `now`; it reaches SECRET_TAPS on the tap that flips the switch, and then starts again. */
export function countTap(previous: TapCount, now: number) : TapCount {
    const isInRow = previous.count > 0 && previous.count < SECRET_TAPS && now - previous.at <= TAP_GAP_MS;

    return { count: isInRow ? previous.count + 1 : 1, at: now };
}

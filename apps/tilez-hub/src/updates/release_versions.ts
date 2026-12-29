// Whether a release is older than the one that runs, by its version (issue #48). Builds order
// releases (app-updates AU-10), but an image built without its build number (a local `docker build`)
// has build 0 and would take any release as newer, an older version too. So:
// - a release of an older x.y.z is older, whatever its build;
// - within one x.y.z, the build decides; where the running build is not known (0), the last number
//   (MDDN: the month, the day and the day's sequence) does. It starts again each year, so a number
//   up to half a year behind, around the year, is older, and one further behind is next year's
//   (1.0.5.12301, 30 December, is older than 1.0.5.1021, 2 January; 1.0.5.1011 is newer than 1.0.5.12311).

/** The numbers of a version such as `1.0.5.11131+4955ef3`: x.y.z, and the last where there is one; undefined for one that is not. */
function numbersOf(version: string) : { release: [number, number, number]; day: number | undefined } | undefined {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);

    if (!match) {
        return undefined;
    }

    return { release: [Number(match[1]), Number(match[2]), Number(match[3])], day: match[4] === undefined ? undefined : Number(match[4]) };
}

/** A year in MDDN, twelve months of 1000, and half of it. */
const A_YEAR = 12_000;
const HALF_A_YEAR = A_YEAR / 2;

/**
 * Whether `offered` is older than `running`: of an older x.y.z, or, where the running build is not
 * known (0), of the same x.y.z and an earlier day. False where either version cannot tell.
 */
export function isOlderRelease(offered: string, running: string, runningBuild: number) : boolean {
    const a = numbersOf(offered);
    const b = numbersOf(running);

    if (!a || !b) {
        return false;
    }

    for (let index = 0; index < 3; index++) {
        if (a.release[index] !== b.release[index]) {
            return a.release[index]! < b.release[index]!;
        }
    }

    if (runningBuild > 0 || a.day === undefined || b.day === undefined) {
        return false;
    }

    // How far the offered day is behind, around the year: December's is 720 behind January's 2nd.
    const behind = (((b.day - a.day) % A_YEAR) + A_YEAR) % A_YEAR;

    return behind > 0 && behind <= HALF_A_YEAR;
}

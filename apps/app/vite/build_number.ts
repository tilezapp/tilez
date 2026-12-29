import { OWN_BUILD } from '../src/diagnostics/app_version.ts';

export interface BuildNumberSource {
    /** CASA_BUILD, which decides where it is set. */
    given: string | undefined;
    /** Whether this is a build of ours: from the private repository, which has the official icons. */
    isOfficial: boolean;
    /** Runs git; undefined where it fails. */
    git: (...args: string[]) => string | undefined;
}

/**
 * The build number that orders releases (app-updates AU-10): CI's `CASA_BUILD`, else the commits up
 * to this one; 0 in a build that cannot count them (a shallow clone, no git), which no release can
 * have, so that such a build takes any release as newer and cannot be signed as an update. Someone's
 * own build, from the public code, has a number above any release's instead (AU-31).
 */
export function buildNumber({ given, isOfficial, git }: BuildNumberSource) : number {
    if (given) {
        return Number(given);
    }

    if (!isOfficial) {
        return OWN_BUILD;
    }

    return git('rev-parse', '--is-shallow-repository') === 'false' ? Number(git('rev-list', '--count', 'HEAD') ?? 0) : 0;
}

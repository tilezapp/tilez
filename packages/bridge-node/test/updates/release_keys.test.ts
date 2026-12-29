import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as shell from '../../src/updates/release_manifest.ts';

// The public keys of the app's releases (app-updates AU-12) are written down in each place that checks
// a signature: the Node shells here, the Android and iOS shells, and tilez-cloud (compared by its own
// test, release_keys.test.ts there). They must agree.

const android = readFileSync(new URL('../../../../apps/android/app/src/main/java/app/casa/AppUpdates.kt', import.meta.url), 'utf8');
const ios = readFileSync(new URL('../../../../apps/ios/Casa/AppUpdates.swift', import.meta.url), 'utf8');

/** The quoted keys of a Kotlin `listOf(…)` or a Swift array, as written there. */
const quoted = (text: string) : string[] => [...text.matchAll(/"([A-Za-z0-9+/=]+)"/g)].map((match) => match[1]!);

describe('release keys', () => {
    it('are the same for the Android shell', () => {
        const release = /val RELEASE_PUBLIC_KEYS: List<String> = listOf\(([^)]*)\)/.exec(android)?.[1];
        const development = /const val DEVELOPMENT_PUBLIC_KEY = "([^"]+)"/.exec(android)?.[1];

        expect(release === undefined ? undefined : quoted(release)).toEqual(shell.RELEASE_PUBLIC_KEYS);
        expect(development).toBe(shell.DEVELOPMENT_PUBLIC_KEY);
    });

    it('are the same for the iOS shell', () => {
        const release = /static let releaseKeys: \[String\] = \[([^\]]*)\]/.exec(ios)?.[1];
        const development = /static let developmentKey = "([^"]+)"/.exec(ios)?.[1];

        expect(release === undefined ? undefined : quoted(release)).toEqual(shell.RELEASE_PUBLIC_KEYS);
        expect(development).toBe(shell.DEVELOPMENT_PUBLIC_KEY);
    });
});

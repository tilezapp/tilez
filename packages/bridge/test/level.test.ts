import { describe, expect, it } from 'vitest';
import iosHost from '../../../apps/ios/Casa/BridgeHost.swift?raw';
import androidHost from '../../../apps/android/app/src/main/java/app/casa/BridgeHost.kt?raw';
import { BRIDGE_LEVEL } from '../src/level.ts';
import protocol from '../src/protocol.ts?raw';
import types from '../src/types.ts?raw';

/**
 * The bridge's contract at the current level (app-updates AU-7). A change to `types.ts` or
 * `protocol.ts` changes it: update it here, and raise `BRIDGE_LEVEL` if a page will rely on the
 * change (a new operation or field), so that no downloaded bundle lands on a shell without it.
 */
const CONTRACT = { level: 1, hash: 'ad53b51a' };

/** FNV-1a over the text with its line ends made the same, so that a checkout with CRLF hashes alike. */
function fingerprint(text: string) : string {
    let hash = 0x811c9dc5;
    for (const char of text.replace(/\r\n/g, '\n')) {
        hash ^= char.codePointAt(0)!;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return hash.toString(16).padStart(8, '0');
}

describe('the bridge level', () => {
    it('goes with the contract', () => {
        expect({ level: BRIDGE_LEVEL, hash: fingerprint(types + protocol) }, 'the bridge contract changed: does BRIDGE_LEVEL need to go up?').toEqual(CONTRACT);
    });

    it('is the shells\' own', () => {
        expect(iosHost).toMatch(new RegExp(`static let level = ${BRIDGE_LEVEL}\\b`));
        expect(androidHost).toMatch(new RegExp(`const val BRIDGE_LEVEL = ${BRIDGE_LEVEL}\\b`));
    });
});

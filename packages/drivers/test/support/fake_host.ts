import type { DataSource } from '@tilez/driver-sdk';
import { createTestHost, type HttpAnswers } from '@tilez/driver-sdk/testing';
import type { BuiltInDriverName } from '../../src/config.ts';
import { BUILT_IN_MANIFESTS } from '../../src/manifests.ts';

/**
 * The harness host with the driver's manifest and config: requests go through the permission gate
 * as in the app, and are answered from a table of URL prefixes (values made up in the real formats),
 * or by a function, for answers that follow what was sent.
 */
export function fakeHost(driver: BuiltInDriverName, config: Record<string, unknown>, answers: HttpAnswers) {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS[driver], config, http: answers });

    return {
        host: test.host,
        calls: test.requests,
        notified: test.notified,
        denied: test.denied,
        get failed() {
            return test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`);
        },
    };
}

export const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...options });

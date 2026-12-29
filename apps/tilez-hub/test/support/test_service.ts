import { startTestService as startCoreService, type TestService, type TestServiceOptions } from '@tilez/server-core/testing';
import { createBridgeModule, readBridgeConfig } from '../../src/bridge/bridge_module.ts';
import { createPresence, newsOf, type Presence } from '../../src/presence/presence.ts';
import { createPresenceModule, findIn } from '../../src/presence/presence_module.ts';

// tilez-hub as main.ts puts it together: the shared service with the bridge, what the browsers and
// apps show (hub-usability.md HB-18), and the pages told of a dashboard saved, renamed or deleted (HB-4).

export type { TestService };

export function startTestService(options: Omit<TestServiceOptions, 'kind' | 'modules' | 'presence'> & { presence?: Presence } = {}) : Promise<TestService> {
    const presence = options.presence ?? createPresence();

    return startCoreService({
        ...options,
        kind: 'tilez-hub',
        presence: (id) => presence.of(id),
        onDashboardChange: (_space, change) => presence.tellPages(newsOf(change)),
        modules: ({ env, pairing, dashboards, log }) => {
            const bridgeConfig = readBridgeConfig(env);

            return [...(bridgeConfig.enabled ? [createBridgeModule(bridgeConfig, pairing, log, presence)] : []), createPresenceModule(presence, findIn(dashboards))];
        },
    });
}

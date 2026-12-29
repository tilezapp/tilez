import { describe, expect, it } from 'vitest';
import { createDriverCatalog } from '@tilez/driver-host';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { parseDashboard } from '@tilez/model';
import { dashboardSecrets } from '../../src/data/dashboard_secrets.ts';

describe('the credentials of a dashboard', () => {
    it('are the fields the drivers mark secret, not a camera\'s address', () => {
        const result = parseDashboard({
            schemaVersion: 1,
            connections: {
                anna: { driver: 'anna', config: { host: '10.0.0.3', username: 'smile', password: 'pw-1234' } },
                hub: { driver: 'hubitat', config: { host: '10.0.0.5', appId: 13, token: 'tok-5678' } },
                p1: { driver: 'homewizardp1', config: { host: '10.0.0.2' } },
                other: { driver: 'not-installed', config: { token: 'unknown-driver' } },
            },
            screens: [{ name: 'Main', tiles: [{ type: 'video', layout: { x: 1, y: 1, width: 4, height: 4 }, options: { url: 'rtsp://10.0.0.9:7447/AbCdEf123' } }] }],
        });
        if (!result.ok) {
            throw new Error(result.issues.join('\n'));
        }

        const drivers = createDriverCatalog({ builtIns: BUILT_IN_MANIFESTS, installed: [], profile: { userDrivers: true } });

        // The username is not a credential; a driver the app does not know has no known secret fields; a
        // camera's address is none since 2026-11-20 (the owner).
        expect(dashboardSecrets(result.dashboard, drivers)).toEqual(['pw-1234', 'tok-5678']);
    });
});

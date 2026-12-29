import { afterEach, describe, expect, it } from 'vitest';
import { offersOf, type ServerInfo } from '../../src/service/server_info_module.ts';
import { startTestService, type TestService } from '../../src/testing/test_service.ts';

describe('GET /api/server (casa-server CS-3)', () => {
    let casa: TestService | undefined;

    afterEach(async () => {
        await casa?.close();
        casa = undefined;
    });

    const info = async (service: TestService) : Promise<ServerInfo> => {
        const answer = await service.request('/api/server');
        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('no-store');

        return JSON.parse(answer.body) as ServerInfo;
    };

    it('says the kind, what the modules mounted offer and pairing by code, to anyone, paired or not', async () => {
        casa = await startTestService();

        expect(await info(casa)).toEqual({ kind: 'tilez-hub', version: 'test', offers: ['dashboards', 'admin'], signIn: ['code'] });
    });

    it('says the hub\'s name where it has one (hub-usability.md HB-11)', async () => {
        casa = await startTestService({ name: 'Pi in the hall' });

        expect((await info(casa)).name).toBe('Pi in the hall');
    });

    it('says open pairing where the server pairs without a code', async () => {
        casa = await startTestService({ openPairing: true });

        expect((await info(casa)).signIn).toEqual(['open']);
    });

    it('is only read', async () => {
        casa = await startTestService();

        expect((await casa.request('/api/server', { method: 'POST', origin: casa.origin, body: {} })).status).not.toBe(200);
    });
});

describe('what a server offers', () => {
    it('follows the modules mounted; the admin page needs the dashboards and the app', () => {
        expect(offersOf(['server', 'pairing', 'bridge', 'dashboards', 'app'])).toEqual(['dashboards', 'admin', 'bridge']);
        expect(offersOf(['pairing', 'dashboards'])).toEqual(['dashboards']);
        expect(offersOf(['dashboards', 'app', 'secrets', 'drivers'])).toEqual(['dashboards', 'admin', 'secrets', 'drivers']);
        expect(offersOf(['app'])).toEqual([]);
        expect(offersOf(['dashboards', 'app', 'logging'])).toEqual(['dashboards', 'admin', 'logging']);
    });
});

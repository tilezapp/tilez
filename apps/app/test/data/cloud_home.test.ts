import { describe, expect, it } from 'vitest';
import { createMockBridge, type HttpRequest } from '@tilez/bridge';
import { addHomeLogin, CLOUD_PATH, createCloudHome, joinCloudHome, leaveCloudHome, type ServerLink } from '../../src/data/casa_server.ts';

// The app's side of a home on Tilez Cloud without keys (docs/specs/accounts-and-storage.md AS-15 to
// AS-18, AS-20), against a stand-in for Tilez Cloud.

const decode = (bytes: Uint8Array | null | undefined) : string => new TextDecoder().decode(bytes ?? undefined);

function setup() {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const bridge = createMockBridge({
        http: async (request: HttpRequest) => {
            const path = new URL(request.url).pathname;
            const body = request.body ? JSON.parse(decode(request.body)) as Record<string, unknown> : undefined;
            const reply = (status: number, value: unknown) => ({ status, body: new TextEncoder().encode(JSON.stringify(value)), headers: {} });

            requests.push({ method: request.method, path, body });

            if (path === '/api/spaces' && request.method === 'POST') {
                return reply(201, { token: 'new-home-token', space: 's1' });
            }

            if (path === '/api/apps/pair') {
                return body?.code === 'ABCD-EFGH' ? reply(200, { token: 'joined-token' }) : reply(403, { error: 'That code is wrong or has expired.' });
            }

            if (path === '/api/spaces/login') {
                return body?.email === 'taken@example.com' ? reply(409, { taken: true, error: 'This address has a login already.' }) : reply(200, { login: body?.email });
            }

            if (path.startsWith('/api/spaces/devices/') && request.method === 'DELETE') {
                return reply(200, {});
            }

            return reply(404, { error: 'not found' });
        },
    });

    return { bridge, requests };
}

const kept = async (bridge: ReturnType<typeof createMockBridge>) : Promise<unknown> => {
    const bytes = await bridge.storage.read(CLOUD_PATH);

    return bytes ? JSON.parse(decode(bytes)) : undefined;
};

const link: ServerLink = { kind: 'app', url: 'https://cloud.tilezapp.com', token: 't'.repeat(43) };

describe('a home on Tilez Cloud without keys', () => {
    it('is created with nothing typed but the device\'s name, and the device keeps its pairing (AS-15)', async () => {
        const { bridge, requests } = setup();

        await createCloudHome(bridge, 'Kitchen tablet');

        expect(requests).toEqual([{ method: 'POST', path: '/api/spaces', body: { name: 'Kitchen tablet' } }]);
        expect(await kept(bridge)).toEqual({ url: 'https://cloud.tilezapp.com', token: 'new-home-token' });
    });

    it('is joined with a device\'s code, and a code that does not work says to ask for a new one (AS-17)', async () => {
        const { bridge } = setup();

        await expect(joinCloudHome(bridge, 'WRNG-CODE', 'Phone')).rejects.toThrow('ask your other device for a new one');
        expect(await kept(bridge)).toBeUndefined();

        await joinCloudHome(bridge, ' ABCD-EFGH ', 'Phone');
        expect(await kept(bridge)).toEqual({ url: 'https://cloud.tilezapp.com', token: 'joined-token' });
    });

    it('gets a login, or says that the address has one already (AS-18, QAS-3)', async () => {
        const { bridge } = setup();

        expect(await addHomeLogin(bridge, link, 'anna@example.com', '123456')).toEqual({ login: 'anna@example.com' });
        expect(await addHomeLogin(bridge, link, 'taken@example.com', '123456')).toEqual({ taken: true });
    });

    it('is left: the device keeps nothing of it (AS-20)', async () => {
        const { bridge, requests } = setup();

        await createCloudHome(bridge, 'Tablet');
        await leaveCloudHome(bridge, link, 'device-1');

        expect(requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/spaces/devices/device-1' });
        expect(await kept(bridge)).toBeUndefined();
    });
});

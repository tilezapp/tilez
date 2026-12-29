import { afterEach, describe, expect, it } from 'vitest';
import { SIMULATED_DISPLAY, SimulatedDisplay } from '@tilez/display-protocol/testing';
import { createPinGuard } from '@tilez/server-core';
import { startTestService, type TestService } from '@tilez/server-core/testing';
import { createDisplaysModule } from '../../src/displays/displays_module.ts';

// A display joins the hub by its pairing mode, and comes back with its token (docs/specs/displays.md
// DY-12, DY-14; the protocol: packages/display-protocol). Through a simulated display.

interface Listed {
    displays: { id: string; name: string; online: boolean; board?: string; dashboard?: string }[];
    requests: { code: string; board: string }[];
}

let casa: TestService | undefined;
const opened: SimulatedDisplay[] = [];

afterEach(async () => {
    for (const display of opened.splice(0)) {
        display.close();
    }

    await casa?.close();
    casa = undefined;
});

async function hub(mode: 'open' | 'pin' | 'code') : Promise<TestService> {
    casa = await startTestService({
        openPairing: mode === 'open',
        modules: ({ pairing, pairingSettings, log }) => [createDisplaysModule({ pairing, settings: pairingSettings, pins: createPinGuard(), log, checkEveryMs: 50 })],
    });

    if (mode === 'pin') {
        casa.pairingSettings.set({ mode: 'pin', pin: '482913' });
    }

    return casa;
}

async function display(service: TestService) : Promise<SimulatedDisplay> {
    const connected = await SimulatedDisplay.connect(`ws://127.0.0.1:${service.port}/display`);

    opened.push(connected);

    return connected;
}

async function listed(service: TestService) : Promise<Listed> {
    const token = await service.pairBrowser('Admin');

    return JSON.parse((await service.request('/api/displays', { token })).body) as Listed;
}

describe('a display joining the hub', () => {
    it('joins at once where pairing is open, and comes back with its token', async () => {
        const service = await hub('open');
        const first = await display(service);

        first.hello();

        const { token } = await first.next('joined');
        const welcome = await first.next('welcome');

        expect(welcome.name).toBe('SIM display 0001');
        expect((await listed(service)).displays).toMatchObject([{ name: 'SIM display 0001', online: true, board: 'sim' }]);

        first.close();
        await first.closed();

        const again = await display(service);

        again.hello(token);

        expect((await again.next('welcome')).name).toBe('SIM display 0001');
        expect(again.messages.some((message) => message.type === 'joined')).toBe(false);
    });

    it('asks for the PIN where the hub has one: a wrong one is refused, the right one joins', async () => {
        const service = await hub('pin');
        const joining = await display(service);

        joining.hello();

        expect(await joining.next('joining')).toEqual({ type: 'joining', mode: 'pin' });

        joining.join('111111');

        expect(await joining.next('refused')).toEqual({ type: 'refused', reason: 'pin' });

        joining.join('482-913');

        expect((await joining.next('joined')).token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
        await joining.next('welcome');
    });

    it('shows a code where the hub pairs with codes, and joins once the admin page allows it', async () => {
        const service = await hub('code');
        const asking = await display(service);

        asking.hello();

        const { code } = await asking.next('joining');

        expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
        expect((await listed(service)).requests).toMatchObject([{ code, board: 'sim' }]);

        const token = await service.pairBrowser('Admin');
        const allowed = await service.request(`/api/displays/requests/${code}`, { method: 'POST', token, origin: service.origin });

        expect(allowed.status).toBe(200);
        await asking.next('joined');
        await asking.next('welcome');
        expect((await listed(service)).requests).toEqual([]);
        expect((await service.request('/api/displays/requests/NONE-NONE', { method: 'POST', token, origin: service.origin })).status).toBe(404);
    });

    it('is turned away once removed on the admin page, and with a token the hub does not know', async () => {
        const service = await hub('open');
        const joined = await display(service);

        joined.hello();

        const { token } = await joined.next('joined');
        const id = (await listed(service)).displays[0]?.id ?? '';

        await service.pairing.revoke(id);

        expect(await joined.next('refused')).toEqual({ type: 'refused', reason: 'removed' });
        await joined.closed();

        const stranger = await display(service);

        stranger.hello(token);

        expect(await stranger.next('refused')).toEqual({ type: 'refused', reason: 'removed' });
    });

    it('turns away a protocol it does not speak, and drops what it cannot read', async () => {
        const service = await hub('open');
        const odd = await display(service);

        odd.send('{"type":"weather"}');
        odd.send('{"type":"hello","protocol":2,"display":{"id":"a1","board":"x","firmware":"9","width":10,"height":10,"formats":[]}}');

        expect(await odd.next('refused')).toEqual({ type: 'refused', reason: 'protocol' });
        expect(service.logged.some((line) => line.includes('unknown type "weather"'))).toBe(true);
    });

    it('shows two displays at once (DY-23): a third is turned away until one goes, and keeps its token', async () => {
        const service = await hub('open');
        const joinAs = async (id: string, token?: string) : Promise<SimulatedDisplay> => {
            const connected = await display(service);

            connected.hello(token, { ...SIMULATED_DISPLAY, id });

            return connected;
        };
        const first = await joinAs('simulated0001');

        await first.next('welcome');
        await (await joinAs('simulated0002')).next('welcome');

        const third = await joinAs('simulated0003');
        const { token } = await third.next('joined');

        expect(await third.next('refused')).toEqual({ type: 'refused', reason: 'full' });
        await third.closed();

        first.close();
        await first.closed();

        await (await joinAs('simulated0003', token)).next('welcome');
    });

    it('keeps the dashboard chosen for a display on the admin page (DY-13)', async () => {
        const service = await hub('open');
        const joined = await display(service);

        joined.hello();
        await joined.next('welcome');

        const token = await service.pairBrowser('Admin');
        const id = (await listed(service)).displays[0]?.id ?? '';
        const choose = (target: string, dashboard: unknown) => service.request(`/api/displays/dashboard/${target}`, { method: 'PUT', token, origin: service.origin, body: { dashboard } });

        expect((await choose(id, 'dashboard-id-1')).status).toBe(200);
        expect((await listed(service)).displays[0]?.dashboard).toBe('dashboard-id-1');
        expect((await choose('nothing', 'dashboard-id-1')).status).toBe(404);
        expect((await choose(id, 42)).status).toBe(400);
        expect((await choose(id, null)).status).toBe(200);
        expect((await listed(service)).displays[0]?.dashboard).toBeUndefined();
    });
});

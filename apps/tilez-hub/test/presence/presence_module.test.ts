import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestService, type TestService } from '../support/test_service.ts';

// An app's word of what it shows (hub-usability.md HB-18): PUT /api/presence, and the admin page's
// list of the browsers and apps with it.

interface Listed {
    id: string;
    name: string;
    online?: boolean;
    showing?: string[];
}

describe('the presence module', () => {
    let casa: TestService;
    let browser: string;
    let app: { token: string; id: string };

    beforeAll(async () => {
        casa = await startTestService();
        browser = await casa.pairBrowser('Admin');

        const paired = JSON.parse((await casa.request('/api/apps/pair', { method: 'POST', body: { code: (await casa.pairing.createCode()).code, name: 'Tilez on iPad' } })).body) as { token: string; client: { id: string } };

        app = { token: paired.token, id: paired.client.id };
    });

    afterAll(async () => {
        await casa.close();
    });

    const listed = async (id: string) : Promise<Listed | undefined> => {
        const answer = JSON.parse((await casa.request('/api/clients', { token: browser })).body) as { clients: Listed[] };

        return answer.clients.find((client) => client.id === id);
    };

    it('lists an app as online, with the dashboard it shows', async () => {
        expect(await listed(app.id)).toMatchObject({ online: false, showing: [] });

        const answer = await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: 'Kitchen' } });

        expect(answer.status).toBe(200);
        expect(await listed(app.id)).toMatchObject({ name: 'Tilez on iPad', online: true, showing: ['Kitchen'] });
    });

    it('answers with the version the hub has of the dashboard the app shows (HB-4)', async () => {
        const text = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] })}\n`;
        const made = await casa.request('/api/dashboards/Kitchen', { method: 'PUT', text, headers: { 'If-None-Match': '*' }, token: browser, origin: casa.origin });
        const { version, id } = JSON.parse(made.body) as { version: string; id: string };

        const answer = await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: 'Kitchen' } });
        const none = await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: 'Garage' } });

        expect(JSON.parse(answer.body)).toEqual({ id, name: 'Kitchen', version });
        expect(JSON.parse(none.body)).toEqual({});
    });

    it('answers by the dashboard\'s id: its new name after a rename, and gone after a delete (HB-6, HB-7)', async () => {
        const as = { token: browser, origin: casa.origin };
        const text = `${JSON.stringify({ schemaVersion: 1, grid: { columns: 4 }, screens: [{ name: 'Main', tiles: [] }] })}\n`;
        const made = JSON.parse((await casa.request('/api/dashboards/Office', { method: 'PUT', text, headers: { 'If-None-Match': '*' }, ...as })).body) as { version: string; id: string };

        await casa.request('/api/dashboards/Office/rename', { method: 'POST', body: { to: 'Study' }, headers: { 'If-Match': `"${made.version}"` }, ...as });
        const renamed = await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: 'Office', id: made.id } });

        await casa.request('/api/dashboards/Study', { method: 'DELETE', headers: { 'If-Match': `"${made.version}"` }, ...as });
        const gone = await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: 'Study', id: made.id } });

        expect(JSON.parse(renamed.body)).toEqual({ id: made.id, name: 'Study', version: made.version });
        expect(JSON.parse(gone.body)).toEqual({ gone: true });
    });

    it('lists it as offline once it goes to the background', async () => {
        await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { away: true } });

        expect(await listed(app.id)).toMatchObject({ online: false, showing: [] });
    });

    it('refuses a browser, which tells it over its bridge connection, and what is not a report', async () => {
        expect((await casa.request('/api/presence', { method: 'PUT', token: browser, origin: casa.origin, body: { dashboard: 'Kitchen' } })).status).toBe(400);
        expect((await casa.request('/api/presence', { method: 'PUT', bearer: app.token, body: { dashboard: '../etc' } })).status).toBe(400);
        expect((await casa.request('/api/presence', { method: 'PUT', bearer: 'x'.repeat(43), body: {} })).status).toBe(403);
    });

    it('is in what tilez-hub says it offers, so that an app tells only a hub that listens', async () => {
        const offers = (JSON.parse((await casa.request('/api/server')).body) as { offers: string[] }).offers;

        expect(offers).toContain('presence');
    });
});

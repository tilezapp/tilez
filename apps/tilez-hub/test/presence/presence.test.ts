import { describe, expect, it } from 'vitest';
import { APP_ONLINE_MS, createPresence, newsOf, reportOf } from '../../src/presence/presence.ts';

// What the browsers and apps show now, and whether they are online (hub-usability.md HB-18).

describe('a browser\'s presence', () => {
    it('is online while one of its pages is open, and shows what each page shows', () => {
        const presence = createPresence();

        expect(presence.of('tablet')).toEqual({ online: false, showing: [] });

        const first = presence.openPage('tablet');

        expect(presence.of('tablet')).toEqual({ online: true, showing: [] });

        first.show('Kitchen');
        const second = presence.openPage('tablet');
        second.show('Hall');

        expect(presence.of('tablet')).toEqual({ online: true, showing: ['Kitchen', 'Hall'] });

        second.show('Kitchen');

        expect(presence.of('tablet').showing).toEqual(['Kitchen']);

        first.close();

        expect(presence.of('tablet')).toEqual({ online: true, showing: ['Kitchen'] });

        second.close();

        expect(presence.of('tablet')).toEqual({ online: false, showing: [] });
    });

    it('keeps each browser\'s pages apart', () => {
        const presence = createPresence();

        presence.openPage('tablet').show('Kitchen');

        expect(presence.of('phone')).toEqual({ online: false, showing: [] });
    });
});

describe('the hub\'s word to its pages (hub-usability.md HB-4)', () => {
    it('tells every open page, and none that closed', () => {
        const presence = createPresence();
        const told: string[] = [];
        const kitchen = presence.openPage('tablet', (text) => told.push(`kitchen ${text}`));

        presence.openPage('phone', (text) => told.push(`phone ${text}`));
        kitchen.close();
        presence.tellPages({ type: 'changed', dashboard: 'Kitchen', version: 'abc' });

        expect(told).toEqual(['phone {"type":"changed","dashboard":"Kitchen","version":"abc"}']);
    });

    it('says a save, a rename and a delete, with the dashboard\'s id (HB-6, HB-7)', () => {
        expect(newsOf({ kind: 'saved', name: 'Kitchen', version: 'v2', id: 'a1' })).toEqual({ type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' });
        expect(newsOf({ kind: 'renamed', from: 'Kitchen', to: 'Hall', id: 'a1' })).toEqual({ type: 'renamed', dashboard: 'Hall', from: 'Kitchen', id: 'a1' });
        expect(newsOf({ kind: 'deleted', name: 'Hall', id: 'a1' })).toEqual({ type: 'deleted', dashboard: 'Hall', id: 'a1' });
    });
});

describe('an app\'s presence', () => {
    it('is online after a report, until a report is late', () => {
        const presence = createPresence();

        presence.report('ipad', { dashboard: 'Kitchen' }, 1_000);

        expect(presence.of('ipad', 1_000)).toEqual({ online: true, showing: ['Kitchen'] });
        expect(presence.of('ipad', 1_000 + APP_ONLINE_MS - 1)).toEqual({ online: true, showing: ['Kitchen'] });
        expect(presence.of('ipad', 1_000 + APP_ONLINE_MS)).toEqual({ online: false, showing: [] });
    });

    it('is offline at once when it goes to the background', () => {
        const presence = createPresence();

        presence.report('ipad', { dashboard: 'Kitchen' }, 1_000);
        presence.report('ipad', { away: true }, 2_000);

        expect(presence.of('ipad', 2_000)).toEqual({ online: false, showing: [] });

        presence.report('ipad', {}, 3_000);

        expect(presence.of('ipad', 3_000)).toEqual({ online: true, showing: [] });
    });
});

describe('what a page or an app sends', () => {
    it('names one of the hub\'s dashboards, or none, or that the app went away', () => {
        expect(reportOf({ dashboard: 'Kitchen tablet' })).toEqual({ dashboard: 'Kitchen tablet' });
        expect(reportOf({})).toEqual({});
        expect(reportOf({ dashboard: null })).toEqual({});
        expect(reportOf({ away: true })).toEqual({ away: true });
        expect(reportOf({ away: false, dashboard: 'Hall' })).toEqual({ dashboard: 'Hall' });
        expect(reportOf({ dashboard: 'Hall', id: '0123456789abcdef' })).toEqual({ dashboard: 'Hall', id: '0123456789abcdef' });
    });

    it('is nothing else', () => {
        for (const value of [null, 'Kitchen', ['Kitchen'], { dashboard: '' }, { dashboard: '../Kitchen' }, { dashboard: 'x'.repeat(65) }, { dashboard: 5 }, { away: 'yes' }, { id: 'xyz' }, { id: 5 }]) {
            expect(reportOf(value)).toBeNull();
        }
    });
});

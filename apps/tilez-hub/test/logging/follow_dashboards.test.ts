import { describe, expect, it } from 'vitest';
import { connectionsOf, followAtStart, followDeleted, followRenamed, followSaved } from '../../src/logging/follow_dashboards.ts';
import { DEFAULT_LOGGING, type LoggedValue, type LoggingConfig } from '../../src/logging/logging_store.ts';

// Logging's connections follow their dashboards' connections (hub-usability.md HB-19, HB-22).

const NOW = new Date('2026-12-16T21:00:00Z');
const HUE = { driver: 'hue', config: { host: '10.0.0.5', key: 'old-key' } };

function configWith(connections: LoggingConfig['connections'], values: LoggedValue[] = []) : LoggingConfig {
    return { ...structuredClone(DEFAULT_LOGGING), connections, values };
}

/** A value taken from a dashboard's tile: of the dashboard `a1`, unless said otherwise; null: one from before ids. */
function valueFrom(dashboard: string, dashboardId: string | null = 'a1') : LoggedValue {
    return { signature: `hue|${dashboard}`, connection: 'Bridge', options: {}, name: 'Ceiling', from: { dashboard, ...(dashboardId === null ? {} : { dashboardId }), tile: 't1', source: 'primary' } };
}

const following = configWith({
    Bridge: { ...HUE, from: { dashboard: 'Kitchen', connection: 'Bridge' }, follows: { dashboard: 'a1', connection: 'Bridge' } },
    Station: { driver: 'ambient-weather', config: { path: 'garden' } },
}, [valueFrom('Kitchen')]);

describe('following a dashboard\'s connection', () => {
    it('takes its settings when the dashboard is saved, and its new name', () => {
        const next = followSaved(following, { id: 'a1', name: 'Kitchen 2', connections: { Bridge: { driver: 'hue', config: { host: '10.0.0.5', key: 'new-key' } } } }, NOW);

        expect(next.connections.Bridge).toEqual({ driver: 'hue', config: { host: '10.0.0.5', key: 'new-key' }, from: { dashboard: 'Kitchen 2', connection: 'Bridge' }, follows: { dashboard: 'a1', connection: 'Bridge' } });
        expect(next.connections.Station).toBe(following.connections.Station);
    });

    it('leaves the configuration as it was when nothing of it changed, or another dashboard was saved', () => {
        expect(followSaved(following, { id: 'a1', name: 'Kitchen', connections: { Bridge: { driver: 'hue', config: { key: 'old-key', host: '10.0.0.5' } } } }, NOW)).toBe(following);
        expect(followSaved(following, { id: 'b2', name: 'Hall', connections: {} }, NOW)).toBe(following);
    });

    it('keeps the connection as logging\'s own when the dashboard was saved without it, or with another kind under its name', () => {
        for (const connections of [{}, { Bridge: { driver: 'homey', config: {} } }]) {
            const next = followSaved(following, { id: 'a1', name: 'Kitchen', connections }, NOW);

            expect(next.connections.Bridge).toEqual({ ...HUE, from: { dashboard: 'Kitchen', connection: 'Bridge' }, kept: { since: NOW.toISOString(), why: 'removed' } });
        }
    });

    it('says the dashboard\'s new name after a rename, also on the values taken from it, and keeps the connection when it is deleted', () => {
        const renamed = followRenamed(following, 'a1', 'Wall');

        expect(renamed.connections.Bridge?.from).toEqual({ dashboard: 'Wall', connection: 'Bridge' });
        expect(renamed.values[0]?.from).toEqual({ dashboard: 'Wall', dashboardId: 'a1', tile: 't1', source: 'primary' });
        expect(followRenamed(following, 'b2', 'Wall')).toBe(following);

        const deleted = followDeleted(following, 'a1', NOW);

        expect(deleted.connections.Bridge).toEqual({ ...HUE, from: { dashboard: 'Kitchen', connection: 'Bridge' }, kept: { since: NOW.toISOString(), why: 'deleted' } });
        expect(deleted.values).toBe(following.values);
    });

    it('gives a value taken from the dashboard its name as it was saved, also with no connection following it', () => {
        const valuesOnly = configWith({}, [valueFrom('Kitchen'), valueFrom('Hall', 'b2')]);
        const saved = followSaved(valuesOnly, { id: 'a1', name: 'Kitchen 2', connections: {} }, NOW);

        expect(saved.values.map((value) => value.from?.dashboard)).toEqual(['Kitchen 2', 'Hall']);
    });
});

describe('at the hub\'s start, the dashboards as they are now', () => {
    const KITCHEN = { id: 'a1', name: 'Kitchen', connections: { Bridge: { driver: 'hue', config: { host: '10.0.0.5', key: 'new-key' } } } };

    it('make copies from before following follow their dashboard when it still has the connection; the others stay as they are', () => {
        const copies = configWith({
            Bridge: { ...HUE, from: { dashboard: 'Kitchen', connection: 'Bridge' } },
            Gone: { ...HUE, from: { dashboard: 'Kitchen', connection: 'Old bridge' } },
            Elsewhere: { ...HUE, from: { dashboard: 'Attic', connection: 'Bridge' } },
        });
        const next = followAtStart(copies, [KITCHEN], new Set(['a1']), NOW);

        expect(next.connections.Bridge).toEqual({ driver: 'hue', config: { host: '10.0.0.5', key: 'new-key' }, from: { dashboard: 'Kitchen', connection: 'Bridge' }, follows: { dashboard: 'a1', connection: 'Bridge' } });
        expect(next.connections.Gone).toBe(copies.connections.Gone);
        expect(next.connections.Elsewhere).toBe(copies.connections.Elsewhere);
    });

    it('give values from before ids their dashboard\'s id, found by its name', () => {
        const next = followAtStart(configWith({}, [valueFrom('Kitchen', null), valueFrom('Attic', null)]), [KITCHEN], new Set(['a1']), NOW);

        expect(next.values.map((value) => value.from?.dashboardId)).toEqual(['a1', undefined]);
    });

    it('bring what changed while the hub was down: settings, a new name, a deleted dashboard', () => {
        const renamed = followAtStart(following, [{ ...KITCHEN, name: 'Wall' }], new Set(['a1']), NOW);

        expect(renamed.connections.Bridge).toMatchObject({ config: { key: 'new-key' }, from: { dashboard: 'Wall', connection: 'Bridge' }, follows: { dashboard: 'a1', connection: 'Bridge' } });
        expect(renamed.values[0]?.from?.dashboard).toBe('Wall');
        expect(followAtStart(following, [], new Set(), NOW).connections.Bridge).toMatchObject({ kept: { since: NOW.toISOString(), why: 'deleted' } });
    });

    it('take no dashboard as gone whose file cannot be read, nor any when not all of them are known', () => {
        expect(followAtStart(following, [], new Set(['a1']), NOW)).toBe(following);
        expect(followAtStart(following, [], undefined, NOW)).toBe(following);
    });
});

describe('a dashboard\'s connections, from its file', () => {
    it('are its connections with a driver and settings, none, or unknown when the file is not JSON', () => {
        expect(connectionsOf(JSON.stringify({ connections: { Bridge: HUE, Broken: { driver: 'hue' } } }))).toEqual({ Bridge: HUE });
        expect(connectionsOf('not json')).toBeUndefined();
        expect(connectionsOf('{}')).toEqual({});
        expect(connectionsOf('null')).toEqual({});
    });
});

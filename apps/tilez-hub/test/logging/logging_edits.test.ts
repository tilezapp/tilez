import { describe, expect, it } from 'vitest';
import { signatureOf } from '@tilez/drivers/signature';
import { applyChange, parseChange, readsDiffer, tagsOf, withCopiedConnection, withFollowedConnection, type Edited } from '../../src/logging/logging_edits.ts';
import { DEFAULT_LOGGING, type LoggingConfig } from '../../src/logging/logging_store.ts';
import { ANNA, dashboardOf, dashboardText, HUBITAT } from './support.ts';

const kitchen = { device: '7', attribute: 'temperature' };
const humidity = { device: '7', attribute: 'humidity' };

/** A logger reading the kitchen's temperature through Hubitat. */
function logged() : LoggingConfig {
    return {
        ...structuredClone(DEFAULT_LOGGING),
        connections: { Hubitat: structuredClone(HUBITAT) },
        values: [{ signature: signatureOf('hubitat', HUBITAT.config, kitchen)!, connection: 'Hubitat', options: kitchen, name: 'Kitchen' }],
    };
}

function config(edited: Edited) : LoggingConfig {
    if (!edited.ok) {
        throw new Error(edited.error);
    }

    return edited.config;
}

describe("the admin page's changes to logging (data-logging DL-23)", () => {
    it('takes only changes of a known shape', () => {
        expect(parseChange({ kind: 'removeValue', signature: 'abc' })).toEqual({ kind: 'removeValue', signature: 'abc' });
        expect(parseChange({ kind: 'removeValue' })).toBe('Say which value.');
        expect(parseChange({ kind: 'settings', keep: { rawDays: '30' } })).toBe('"keep" has numbers of days.');
        expect(parseChange({ kind: 'everything' })).toBe('There is no change "everything".');
        expect(parseChange('settings')).toBe('A change is needed ("kind").');
    });

    it('changes how long values are kept, the averages at least as long as every value', () => {
        expect(config(applyChange(logged(), { kind: 'settings', keep: { rawDays: 60 } }))).toMatchObject({ keep: { rawDays: 60, rollupDays: 730 } });
        expect(applyChange(logged(), { kind: 'settings', keep: { rollupDays: 10 } })).toEqual({ ok: false, error: 'Hourly averages are kept at least as long as every value.' });
        expect(applyChange(logged(), { kind: 'settings', keep: { rawDays: 0.5 } })).toMatchObject({ ok: false });
    });

    it('adds values to a connection; one logged already is read again, not added twice (DL-5)', () => {
        const off = { ...logged(), values: logged().values.map((value) => ({ ...value, off: true as const })) };
        const next = config(applyChange(off, { kind: 'addValues', connection: 'Hubitat', values: [{ options: kitchen, name: 'Kitchen again' }, { options: humidity, name: ' Kitchen humidity ', unit: '%' }] }));

        expect(next.values).toEqual([
            { signature: signatureOf('hubitat', HUBITAT.config, kitchen), connection: 'Hubitat', options: kitchen, name: 'Kitchen' },
            { signature: signatureOf('hubitat', HUBITAT.config, humidity), connection: 'Hubitat', options: humidity, name: 'Kitchen humidity', unit: '%' },
        ]);
    });

    it("changes a value's name, unit and transform; a transform that does not work is refused", () => {
        const signature = logged().values[0]!.signature;
        const notNumber = { ...logged(), values: logged().values.map((value) => ({ ...value, notNumber: true as const })) };
        const next = config(applyChange(notNumber, { kind: 'changeValue', signature, name: 'Kitchen', unit: '°C', transform: 'ftoc(value)', off: true }));

        // A new transform tries a value that gave no number again.
        expect(next.values[0]).toEqual({ signature, connection: 'Hubitat', options: kitchen, name: 'Kitchen', unit: '°C', transform: 'ftoc(value)', off: true });
        expect(config(applyChange(next, { kind: 'changeValue', signature, unit: null, transform: null, off: false })).values[0]).toEqual({ signature, connection: 'Hubitat', options: kitchen, name: 'Kitchen' });
        expect(applyChange(next, { kind: 'changeValue', signature, transform: 'nonsense(value)' })).toMatchObject({ ok: false });
        expect(applyChange(next, { kind: 'changeValue', signature, name: ' ' })).toMatchObject({ ok: false });
    });

    it('moves its values with a connection renamed or given a new address', () => {
        const before = logged();
        const moved = config(applyChange(before, { kind: 'keepConnection', id: 'Hub', previous: 'Hubitat', driver: 'hubitat', config: { ...HUBITAT.config, host: '10.0.0.21' } }));
        const value = moved.values[0]!;

        expect(Object.keys(moved.connections)).toEqual(['Hub']);
        expect(value.connection).toBe('Hub');
        expect(value.signature).toBe(signatureOf('hubitat', { ...HUBITAT.config, host: '10.0.0.21' }, kitchen));
        // Its tags follow the new name: its history goes on in a new series.
        expect(tagsOf(value)).toEqual({ connection: 'Hub', device: '7', attribute: 'temperature' });
        expect(readsDiffer(before, moved)).toBe(true);
        // A new token is the same system: the same signature.
        expect(config(applyChange(before, { kind: 'keepConnection', id: 'Hubitat', driver: 'hubitat', config: { ...HUBITAT.config, token: 'another' } })).values).toEqual(before.values);
    });

    it('refuses a connection to a system read already, a taken name, a bad name, or a driver that is not built in', () => {
        const before = logged();

        expect(applyChange(before, { kind: 'keepConnection', id: 'Second', driver: 'hubitat', config: { ...HUBITAT.config, token: 'another' } })).toEqual({ ok: false, error: 'The connection "Hubitat" reads this system already.' });
        expect(config(applyChange(before, { kind: 'keepConnection', id: 'Anna', ...ANNA })).connections.Anna).toEqual(ANNA);
        expect(applyChange({ ...before, connections: { ...before.connections, Anna: ANNA } }, { kind: 'keepConnection', id: 'Anna', previous: 'Hubitat', ...HUBITAT })).toMatchObject({ ok: false, error: 'There is a connection called "Anna" already.' });
        expect(applyChange(before, { kind: 'keepConnection', id: 'my hub', ...ANNA })).toMatchObject({ ok: false });
        expect(applyChange(before, { kind: 'keepConnection', id: 'Mine', driver: 'my-own', config: {} })).toMatchObject({ ok: false });
    });

    it('copies a dashboard connection under a free name, unless its system is read already (DL-1)', () => {
        const dashboard = dashboardOf(dashboardText({ Hubitat: { ...HUBITAT, config: { ...HUBITAT.config, token: 'other' } }, Anna: ANNA }, []));
        const copied = withCopiedConnection({ ...logged(), connections: { ...logged().connections, Anna: { driver: 'anna', config: { host: '10.0.0.4' } } } }, 'main', dashboard, 'Anna');

        expect(copied).toMatchObject({ ok: true, id: 'Anna-2' });
        expect(copied.ok && copied.config.connections['Anna-2']).toEqual({ ...ANNA, from: { dashboard: 'main', connection: 'Anna' } });
        expect(withCopiedConnection(logged(), 'main', dashboard, 'Hubitat')).toEqual({ ok: false, error: 'The connection "Hubitat" reads this system already.' });

        // With the dashboard's id it follows the dashboard's connection (hub-usability.md HB-19).
        const following = withCopiedConnection(logged(), 'main', dashboard, 'Anna', 'a1');

        expect(following.ok && following.config.connections.Anna).toEqual({ ...ANNA, from: { dashboard: 'main', connection: 'Anna' }, follows: { dashboard: 'a1', connection: 'Anna' } });
    });

    it('points a connection of logging\'s own at a dashboard\'s connection of its kind, which it follows from then on (HB-22)', () => {
        const renewed = { ...HUBITAT, config: { ...HUBITAT.config, host: '10.0.0.30', token: 'renewed' } };
        const dashboard = dashboardOf(dashboardText({ Hub: renewed, Anna: ANNA }, []));
        const before = { ...logged(), connections: { Hubitat: { ...structuredClone(HUBITAT), from: { dashboard: 'Kitchen', connection: 'Hubitat' }, kept: { since: '2026-12-16T21:00:00.000Z', why: 'deleted' as const } } } };
        const followed = config(withFollowedConnection(before, 'Hubitat', 'Hall', dashboard, 'Hub', 'b2'));

        expect(followed.connections.Hubitat).toEqual({ ...renewed, from: { dashboard: 'Hall', connection: 'Hub' }, follows: { dashboard: 'b2', connection: 'Hub' } });
        // Its values go on through it, reading the system it now reads.
        expect(followed.values[0]).toMatchObject({ connection: 'Hubitat', signature: signatureOf('hubitat', renewed.config, kitchen) });

        expect(withFollowedConnection(before, 'Gone', 'Hall', dashboard, 'Hub', 'b2')).toEqual({ ok: false, error: 'There is no connection "Gone".' });
        expect(withFollowedConnection(before, 'Hubitat', 'Hall', dashboard, 'Nope', 'b2')).toEqual({ ok: false, error: 'The dashboard "Hall" has no connection "Nope".' });
        expect(withFollowedConnection(before, 'Hubitat', 'Hall', dashboard, 'Anna', 'b2')).toEqual({ ok: false, error: '"Anna" in "Hall" is another kind of connection.' });
        expect(withFollowedConnection({ ...before, connections: { ...before.connections, Other: structuredClone(renewed) } }, 'Hubitat', 'Hall', dashboard, 'Hub', 'b2')).toEqual({ ok: false, error: 'The connection "Other" reads this system already.' });
        expect(withFollowedConnection(before, 'Hubitat', 'Hall', dashboard, 'Hub', undefined)).toMatchObject({ ok: false });
        expect(parseChange({ kind: 'followConnection', id: 'Hubitat', dashboard: 'Hall', connection: 'Hub' })).toEqual({ kind: 'followConnection', id: 'Hubitat', dashboard: 'Hall', connection: 'Hub' });
        expect(parseChange({ kind: 'followConnection', id: 'Hubitat' })).toBe('Say which connection, and which dashboard and connection it follows.');
    });

    it('keeps a changed connection in its place in the list: a new name, new settings, a dashboard\'s followed; a new one last', () => {
        const hall = { driver: 'hubitat', config: { ...HUBITAT.config, host: '10.0.0.21' } };
        const before = { ...logged(), connections: { Hubitat: structuredClone(HUBITAT), Anna: structuredClone(ANNA), Hall: structuredClone(hall) } };
        const dashboard = dashboardOf(dashboardText({ Hub: { ...HUBITAT, config: { ...HUBITAT.config, token: 'renewed' } } }, []));

        expect(Object.keys(config(applyChange(before, { kind: 'keepConnection', id: 'Hub', previous: 'Hubitat', ...HUBITAT })).connections)).toEqual(['Hub', 'Anna', 'Hall']);
        expect(Object.keys(config(applyChange(before, { kind: 'keepConnection', id: 'Anna', driver: 'anna', config: { ...ANNA.config, host: '10.0.0.9' } })).connections)).toEqual(['Hubitat', 'Anna', 'Hall']);
        expect(Object.keys(config(withFollowedConnection(before, 'Hubitat', 'Kitchen', dashboard, 'Hub', 'a1')).connections)).toEqual(['Hubitat', 'Anna', 'Hall']);
        expect(Object.keys(config(applyChange(before, { kind: 'keepConnection', id: 'Garden', driver: 'hubitat', config: { ...HUBITAT.config, host: '10.0.0.40' } })).connections)).toEqual(['Hubitat', 'Anna', 'Hall', 'Garden']);
    });

    it('lets a connection taken from a dashboard keep following it when only its name changes; changed settings make it logging\'s own (HB-19)', () => {
        const origin = { from: { dashboard: 'main', connection: 'Hubitat' }, follows: { dashboard: 'a1', connection: 'Hubitat' } };
        const before = { ...logged(), connections: { Hubitat: { ...structuredClone(HUBITAT), ...origin } } };
        const reordered = Object.fromEntries(Object.entries(HUBITAT.config).reverse());

        expect(config(applyChange(before, { kind: 'keepConnection', id: 'Hub', previous: 'Hubitat', driver: 'hubitat', config: reordered })).connections.Hub).toEqual({ ...HUBITAT, ...origin });
        expect(config(applyChange(before, { kind: 'keepConnection', id: 'Hubitat', driver: 'hubitat', config: { ...HUBITAT.config, token: 'another' } })).connections.Hubitat).toEqual({ driver: 'hubitat', config: { ...HUBITAT.config, token: 'another' } });

        const kept = { ...logged(), connections: { Hubitat: { ...structuredClone(HUBITAT), from: origin.from, kept: { since: '2026-12-16T21:00:00.000Z', why: 'deleted' as const } } } };

        expect(config(applyChange(kept, { kind: 'keepConnection', id: 'Hub', previous: 'Hubitat', driver: 'hubitat', config: HUBITAT.config })).connections.Hub).toEqual(kept.connections.Hubitat);
    });

    it("names a value's tags after its options, none of them `value` (DL-17)", () => {
        const evcc = { signature: 's', connection: 'evcc', name: 'Charge power', options: { id: 'x', part: 'loadpoints/@db:34', value: 'chargePower', refreshInterval: 10 } };

        expect(tagsOf(evcc)).toEqual({ connection: 'evcc', part: 'loadpoints/@db:34', attribute: 'chargePower' });
        expect(tagsOf({ ...evcc, options: { attribute: 'a', value: 'b' } })).toEqual({ connection: 'evcc', attribute: 'a', value_option: 'b' });
        // InfluxDB takes no empty tag.
        expect(tagsOf({ ...evcc, options: { part: 'site', value: '' } })).toEqual({ connection: 'evcc', part: 'site' });
    });

    it('adds, changes, renames and removes an InfluxDB, keeping only what its version uses (DL-19)', () => {
        const target = { id: 'home', version: 1 as const, url: 'http://10.0.0.9:8086', database: 'home', org: 'left over', token: '' };
        const added = config(applyChange(logged(), { kind: 'keepInflux', target }));

        expect(added.influx).toEqual([{ id: 'home', version: 1, url: 'http://10.0.0.9:8086', database: 'home' }]);
        expect(readsDiffer(logged(), added)).toBe(false);
        expect(applyChange(added, { kind: 'keepInflux', target: { ...target, id: 'home' } })).toMatchObject({ ok: true });
        expect(applyChange(added, { kind: 'keepInflux', target: { id: 'cloud', version: 2, url: 'http://10.0.0.9:8086', org: 'casa' } })).toEqual({ ok: false, error: 'InfluxDB 2 needs its organization, bucket and API token.' });

        const renamed = config(applyChange(added, { kind: 'keepInflux', target: { ...target, id: 'local' }, previous: 'home' }));

        expect(renamed.influx.map((each) => each.id)).toEqual(['local']);
        expect(config(applyChange(renamed, { kind: 'removeInflux', id: 'local' })).influx).toEqual([]);
        expect(parseChange({ kind: 'keepInflux', target: { id: 'x', url: 'http://a', version: 3 } })).toBe('An InfluxDB needs a name, an address and its version, 1 or 2.');
    });

    it('removes a connection with its values, and a value', () => {
        const before = logged();

        expect(config(applyChange(before, { kind: 'removeConnection', id: 'Hubitat' }))).toMatchObject({ connections: {}, values: [] });
        expect(config(applyChange(before, { kind: 'removeValue', signature: before.values[0]!.signature })).values).toEqual([]);
        expect(readsDiffer(before, config(applyChange(before, { kind: 'changeValue', signature: before.values[0]!.signature, name: 'Cooking', unit: '°C' })))).toBe(false);
    });
});

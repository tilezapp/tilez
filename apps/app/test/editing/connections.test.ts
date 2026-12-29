import { describe, expect, it } from 'vitest';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { parseDashboard } from '@tilez/model';
import { configFields, configFrom, configProblems, connectionAddress, isToggledOn, shownValue } from '../../src/editing/config_form.ts';
import { deleteConnection, renameConnection, setConnection, tilesUsing, type Draft } from '../../src/editing/dashboard_edits.ts';

function draftOf(file: object) : Draft {
    const parsed = parseDashboard(JSON.stringify(file));
    if (!parsed.ok) {
        throw new Error(parsed.issues.join('; '));
    }

    return { dashboard: parsed.dashboard, origins: new Map() };
}

const DRAFT = draftOf({
    schemaVersion: 1,
    connections: {
        hub: { driver: 'hubitat', config: { host: '192.168.1.181', appId: 4, token: 'tok' } },
        p1: { driver: 'homewizardp1', config: { host: '192.168.1.98' } },
    },
    grid: { columns: 4 },
    screens: [
        {
            name: 'Main',
            tiles: [
                { type: 'light', label: 'Hall', layout: { x: 1, y: 1, width: 1, height: 1 }, dataSource: { connection: 'hub', params: { device: '7' } } },
                { type: 'group', label: 'Box', layout: { x: 2, y: 1, width: 2, height: 2 } },
            ],
        },
        { name: 'Energy', tiles: [{ type: 'value', label: 'Power', layout: { x: 1, y: 1, width: 1, height: 1 }, dataSource: { connection: 'p1', params: { attribute: 'power' } } }] },
    ],
});

describe('connections in the working copy (C-2, C-5)', () => {
    it('says which tiles use a connection, on which screen', () => {
        expect(tilesUsing(DRAFT.dashboard, 'hub').map(({ screen, tile }) => `${screen}: ${tile.label}`)).toEqual(['Main: Hall']);
        expect(tilesUsing(DRAFT.dashboard, 'p1').map(({ screen, tile }) => `${screen}: ${tile.label}`)).toEqual(['Energy: Power']);
        expect(tilesUsing(DRAFT.dashboard, 'nothing')).toEqual([]);
    });

    it('adds and replaces a connection', () => {
        const added = setConnection(DRAFT, 'anna', { driver: 'anna', config: { host: '192.168.1.166' } });
        expect(Object.keys(added.dashboard.connections)).toEqual(['hub', 'p1', 'anna']);
        const changed = setConnection(added, 'p1', { driver: 'homewizardp1', config: { host: '192.168.1.99' } });
        expect(changed.dashboard.connections.p1?.config).toEqual({ host: '192.168.1.99' });
        expect(Object.keys(changed.dashboard.connections)).toEqual(['hub', 'p1', 'anna']);
    });

    it('renames a connection in its place, and in the tiles that read from it', () => {
        const renamed = renameConnection(DRAFT, 'hub', 'hubitat');
        expect(Object.keys(renamed.dashboard.connections)).toEqual(['hubitat', 'p1']);
        expect(tilesUsing(renamed.dashboard, 'hubitat').map(({ tile }) => tile.label)).toEqual(['Hall']);
        expect(tilesUsing(renamed.dashboard, 'hub')).toEqual([]);
        // Other tiles and the group untouched.
        expect(renamed.dashboard.screens[1]).toBe(DRAFT.dashboard.screens[1]);
    });

    it('deletes a connection and leaves its tiles reading from it', () => {
        const deleted = deleteConnection(DRAFT, 'hub');
        expect(Object.keys(deleted.dashboard.connections)).toEqual(['p1']);
        expect(tilesUsing(deleted.dashboard, 'hub').map(({ tile }) => tile.label)).toEqual(['Hall']);
    });
});

describe('the connection form (C-2, C-3)', () => {
    const hubitat = configFields(BUILT_IN_MANIFESTS.hubitat.configSchema);

    it('reads the fields of a driver\'s configuration schema', () => {
        expect(hubitat.map((field) => `${field.name} "${field.label}" ${field.kind}${field.isRequired ? ' required' : ''}`)).toEqual([
            'host "Address" text required',
            'appId "Maker API app ID" number required',
            'token "Access token" secret required',
            'refreshInterval "Refresh every" number',
        ]);
    });

    it('offers a field with a list of values as a choice, by the names the schema gives them', () => {
        const uconnect = configFields(BUILT_IN_MANIFESTS.uconnect.configSchema);
        const brand = uconnect.find((field) => field.name === 'brand')!;
        expect(brand).toMatchObject({ kind: 'choice', label: 'Brand and region', isRequired: false });
        expect(brand.choices?.slice(0, 2)).toEqual([{ value: 'FIAT_EU', label: 'Fiat, Europe' }, { value: 'FIAT_US', label: 'Fiat, US' }]);
        expect(uconnect.map((field) => field.kind)).toEqual(['choice', 'text', 'secret', 'secret', 'number']);
        // Without names, the values themselves.
        expect(configFields(BUILT_IN_MANIFESTS['casa-weather'].configSchema).find((field) => field.name === 'units')?.choices).toEqual([{ value: 'metric', label: 'metric' }, { value: 'imperial', label: 'imperial' }]);
        expect(configFrom([brand], { brand: 'ALFA_ROMEO_EU' }, {})).toEqual({ brand: 'ALFA_ROMEO_EU' });
        expect(configFrom([brand], { brand: '' }, {})).toEqual({});
    });

    it('offers a field that is on or off as a toggle, showing what the driver does when it is left out', () => {
        const fields = configFields({ type: 'object', properties: { lat: { type: 'number' }, smooth: { type: 'boolean', title: 'Smooth', default: true } }, required: ['lat'] });
        expect(fields.map((field) => field.kind)).toEqual(['number', 'toggle']);

        const smooth = fields.find((field) => field.name === 'smooth')!;
        expect(smooth).toMatchObject({ label: 'Smooth', isRequired: false, isOnByDefault: true });
        expect(isToggledOn(smooth, '')).toBe(true);
        expect(isToggledOn(smooth, shownValue(smooth, false))).toBe(false);
        expect(isToggledOn(smooth, shownValue(smooth, true))).toBe(true);

        // Kept as true or false, not the text; left out when not touched.
        const stored = { lat: 50.85 };
        expect(configFrom(fields, { lat: '50.85', smooth: 'false' }, stored)).toEqual({ lat: 50.85, smooth: false });
        expect(configFrom(fields, { lat: '50.85', smooth: '' }, stored).smooth).toBeUndefined();

        // Without a default it shows off; a required one holds what it shows.
        const [enabled] = configFields({ type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] });
        expect(enabled).toMatchObject({ kind: 'toggle', isRequired: true });
        expect(isToggledOn(enabled!, '')).toBe(false);
        expect(configFrom([enabled!], {}, {})).toEqual({ enabled: false });
    });

    it('never shows a secret, and keeps the stored one unless a new one is typed', () => {
        const stored = { host: '192.168.1.181', appId: 4, token: 'tok', extra: true };
        const token = hubitat.find((field) => field.name === 'token')!;
        expect(shownValue(token, stored.token)).toBe('');
        expect(configFrom(hubitat, { host: '192.168.1.182', appId: '5', token: '' }, stored)).toEqual({ extra: true, host: '192.168.1.182', appId: 5, token: 'tok' });
        expect(configFrom(hubitat, { host: '192.168.1.182', appId: '5', token: 'new' }, stored).token).toBe('new');
        // An empty field is left out.
        expect(configFrom(hubitat, { host: '192.168.1.182', appId: '5', refreshInterval: ' ' }, {}).refreshInterval).toBeUndefined();
    });

    it('takes a comma for the decimal sign, but not where it may stand for thousands', () => {
        const [cost] = configFields({ type: 'object', properties: { cost: { type: 'number' } } });
        const typed = (text: string) : unknown => configFrom([cost!], { cost: text }).cost;

        expect([typed('1,1'), typed('0,125'), typed('-0,02'), typed('1.1'), typed('10000')]).toEqual([1.1, 0.125, -0.02, 1.1, 10_000]);
        // Left as typed, so that the form says it is no number.
        expect([typed('10,000'), typed('1,2,3'), typed('1.000,5')]).toEqual(['10,000', '1,2,3', '1.000,5']);
    });

    it('keeps headers as a text, and those this device does not have until others are typed (HA-2)', () => {
        const fields = configFields(BUILT_IN_MANIFESTS['http-api'].configSchema);
        const headers = fields.find((field) => field.name === 'headers')!;
        const stored = { url: 'https://a.test/', headers: '${secret:api.headers}' };

        expect(headers.kind).toBe('headers');
        expect(shownValue(headers, 'A: 1')).toBe('A: 1');
        expect(shownValue(headers, stored.headers)).toBe('');
        expect(configFrom(fields, { url: 'https://a.test/' }, stored)).toEqual(stored);
        expect(configFrom(fields, { url: 'https://a.test/', headers: 'A: 1' }, stored).headers).toBe('A: 1');
        // All of them removed.
        expect(configFrom(fields, { url: 'https://a.test/', headers: '' }, { ...stored, headers: 'A: 1' })).toEqual({ url: 'https://a.test/' });
    });

    it('says what is missing or wrong, in words', () => {
        expect(configProblems('hubitat', hubitat, { host: '192.168.1.181' })).toEqual(['Maker API app ID is needed', 'Access token is needed']);
        expect(configProblems('hubitat', hubitat, { host: '192.168.1.181', appId: 4, token: 'tok' })).toEqual([]);
        expect(configProblems('hubitat', hubitat, { host: '192.168.1.181', appId: 'four', token: 'tok' })[0]).toMatch(/^Maker API app ID: /);
    });

    it('shows the address a connection reaches', () => {
        expect(connectionAddress(['host'], { host: '192.168.1.181', token: 'tok' })).toBe('192.168.1.181');
        expect(connectionAddress(['url'], { url: 'http://influx.test:8086' })).toBe('http://influx.test:8086');
        expect(connectionAddress(['host'], {})).toBeUndefined();
    });
});


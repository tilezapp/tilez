import { describe, expect, it } from 'vitest';
import { parseManifest, samePermissions, manifestSecretKeys, type DriverPermissions } from '../src/manifest.ts';
import { canonicalHost, createPermissionGate, hostOfConfigValue } from '../src/permission_gate.ts';

const permissions = (overrides: Partial<DriverPermissions> = {}) : DriverPermissions => ({
    hosts: [],
    configHosts: [],
    ws: false,
    tcp: false,
    ...overrides,
});

describe('permission gate', () => {
    it('allows the hosts the configuration names, in any form, and nothing else', () => {
        const gate = createPermissionGate(permissions({ configHosts: ['host', 'url', 'mirrors'] }), {
            host: '192.168.1.20:8080',
            url: 'https://Influx.Example.com:8086/query?db=x',
            mirrors: ['[fe80::1]:80', 'nas.local'],
            other: 'evil.example.net',
        });

        expect(gate.checkHttp('http://192.168.1.20/api/v1/data')).toEqual({ ok: true, value: 'http://192.168.1.20/api/v1/data' });
        expect(gate.checkHttp('http://192.168.1.20:9999/')).toMatchObject({ ok: true });
        expect(gate.checkHttp('https://influx.example.com/ping')).toMatchObject({ ok: true });
        expect(gate.checkHttp('http://[fe80::1]/')).toMatchObject({ ok: true });
        expect(gate.checkHttp('http://NAS.local./x')).toEqual({ ok: true, value: 'http://nas.local./x' });
        expect(gate.checkHttp('http://evil.example.net/')).toMatchObject({ ok: false, reason: expect.stringContaining('not permitted: evil.example.net') });
        expect(gate.checkHttp('http://192.168.1.21/')).toMatchObject({ ok: false });
    });

    it('is not fooled by other spellings of a host', () => {
        const gate = createPermissionGate(permissions({ hosts: ['127.0.0.1', 'device.local'] }), {});

        // The URL parser reads these as the allowed hosts, and the request goes out in its form.
        expect(gate.checkHttp('http://0x7f.1/')).toEqual({ ok: true, value: 'http://127.0.0.1/' });
        expect(gate.checkHttp('http://DEVICE.LOCAL/')).toEqual({ ok: true, value: 'http://device.local/' });
        // And these are other hosts.
        expect(gate.checkHttp('http://device.local@evil.com/')).toMatchObject({ ok: false, reason: expect.stringContaining('evil.com') });
        expect(gate.checkHttp('http://evil.com#@device.local/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('http://evil.com\\@device.local/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('http://device.local.evil.com/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('http://127.0.0.1.nip.io/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('not a url')).toEqual({ ok: false, reason: 'not a valid URL' });
    });

    it('matches subdomain wildcards and IPv4 ranges, and never a name against a range', () => {
        const gate = createPermissionGate(permissions({ hosts: ['*.example.com', '10.1.0.0/16'] }), {});

        expect(gate.checkHttp('https://api.example.com/')).toMatchObject({ ok: true });
        expect(gate.checkHttp('https://a.b.example.com/')).toMatchObject({ ok: true });
        expect(gate.checkHttp('https://example.com/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('https://badexample.com/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('http://10.1.255.3/')).toMatchObject({ ok: true });
        expect(gate.checkHttp('http://10.2.0.1/')).toMatchObject({ ok: false });
        expect(gate.checkHttp('http://10.1.0.1.example.org/')).toMatchObject({ ok: false });
    });

    it('allows only http(s) for fetch, and WebSocket and TCP only when the manifest says so', () => {
        const closed = createPermissionGate(permissions({ hosts: ['hub.local'] }), {});
        expect(closed.checkHttp('file:///etc/passwd')).toMatchObject({ ok: false, reason: expect.stringContaining('file:') });
        expect(closed.checkWs('ws://hub.local/eventsocket')).toMatchObject({ ok: false, reason: expect.stringContaining('WebSocket') });
        expect(closed.checkTcp('hub.local', 554)).toMatchObject({ ok: false, reason: expect.stringContaining('TCP') });

        const open = createPermissionGate(permissions({ hosts: ['hub.local', '::1'], ws: true, tcp: true }), {});
        expect(open.checkWs('ws://hub.local/eventsocket')).toMatchObject({ ok: true });
        expect(open.checkWs('http://hub.local/')).toMatchObject({ ok: false });
        expect(open.checkTcp('HUB.local', 554)).toEqual({ ok: true, value: 'hub.local' });
        expect(open.checkTcp('::1', 554)).toEqual({ ok: true, value: '::1' });
        expect(open.checkTcp('hub.local', 0)).toMatchObject({ ok: false });
        expect(open.checkTcp('other.local', 554)).toMatchObject({ ok: false });
        expect(open.checkTcp('hub.local/x', 554)).toMatchObject({ ok: false });
    });

    it('reads hosts from configuration values', () => {
        expect(hostOfConfigValue('rtsp://user:pass@Cam.local:554/stream')).toBe('cam.local');
        expect(hostOfConfigValue('[::1]:8080')).toBe('[::1]');
        expect(hostOfConfigValue('fe80::2')).toBe('[fe80::2]');
        expect(hostOfConfigValue('host.lan:80')).toBe('host.lan');
        expect(hostOfConfigValue('a b')).toBeUndefined();
        expect(canonicalHost('example.com/path')).toBeUndefined();
    });
});

describe('manifest', () => {
    const valid = {
        id: 'json-http',
        name: 'JSON over HTTP',
        version: '1.0.0',
        permissions: { configHosts: ['url'] },
        configSchema: { type: 'object', properties: { url: { type: 'string' }, token: { type: 'string', secret: true } } },
    };

    it('reads a valid manifest with defaults', () => {
        const result = parseManifest(valid);
        expect(result).toMatchObject({ ok: true, manifest: { entry: 'driver.js', permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false } } });
        if (result.ok) {
            expect(manifestSecretKeys(result.manifest)).toEqual(['token']);
        }
    });

    it('keeps a source schema, and refuses one that is not an object (M-1)', () => {
        const sourceSchema = { type: 'object', properties: { device: { type: 'string', title: 'Device', 'x-choices': true } } };
        expect(parseManifest({ ...valid, sourceSchema })).toMatchObject({ ok: true, manifest: { sourceSchema } });
        expect(parseManifest({ ...valid, sourceSchema: 'device' })).toEqual({ ok: false, issues: ['sourceSchema: a JSON Schema object'] });
    });

    it('keeps a known category, leaves out an unknown one, and refuses one that is not text (DC-2)', () => {
        expect(parseManifest({ ...valid, category: 'energy' })).toMatchObject({ ok: true, manifest: { category: 'energy' } });

        const unknown = parseManifest({ ...valid, category: 'kitchen' });
        expect(unknown.ok).toBe(true);
        expect(unknown.ok && 'category' in unknown.manifest).toBe(false);

        expect(parseManifest({ ...valid, category: 3 })).toEqual({ ok: false, issues: ['category: one of hubs, weather, energy, climate, database'] });
    });

    it('refuses bad ids, entries, unknown permissions and host patterns that allow too much', () => {
        const result = parseManifest({
            ...valid,
            id: 'Bad_Id',
            entry: '../escape.js',
            permissions: { hosts: ['*', '10.0.0.0/4', 'ok.example.com', '*.10.0.0.1'], network: true, tcp: 'yes' },
        });

        expect(result.ok).toBe(false);
        expect(result.ok ? [] : result.issues).toEqual([
            'id: lower-case letters, digits and -, at most 64',
            'entry: a .js file next to the manifest',
            'permissions.hosts: "*" allows every host',
            'permissions.hosts: "10.0.0.0/4" is wider than /8',
            'permissions.hosts: "*.10.0.0.1" is not a host name after *.',
            'permissions.network: not a known permission',
            'permissions.tcp: true or false',
        ]);
    });

    it('compares permissions regardless of order', () => {
        const a = permissions({ hosts: ['a.local', 'b.local'], configHosts: ['host'] });
        expect(samePermissions(a, permissions({ hosts: ['b.local', 'a.local'], configHosts: ['host'] }))).toBe(true);
        expect(samePermissions(a, { ...a, tcp: true })).toBe(false);
    });
});

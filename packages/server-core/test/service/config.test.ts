import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, readServiceConfig, type ConfigOptions } from '../../src/service/config.ts';

const NODE: ConfigOptions = { kind: 'tilez-hub', defaultWebRoot: 'www' };
const CLOUD: ConfigOptions = { kind: 'tilez-cloud', defaultWebRoot: 'www' };

describe('service settings', () => {
    it('keep credentials in the files unless told, and apart only with a key file outside the data folder (secrets SE-5, SE-6)', () => {
        expect(readServiceConfig({}, NODE)).toMatchObject({ secrets: 'file', secretKeyFile: undefined });

        const store = readServiceConfig({ CASA_DATA: 'data', CASA_SECRETS: 'store', CASA_SECRET_KEY_FILE: 'keys/casa.key' }, NODE);
        expect(store).toMatchObject({ secrets: 'store', secretKeyFile: path.resolve('keys/casa.key') });

        expect(() => readServiceConfig({ CASA_SECRETS: 'store' }, NODE)).toThrow(/needs CASA_SECRET_KEY_FILE/);
        expect(() => readServiceConfig({ CASA_DATA: 'data', CASA_SECRETS: 'store', CASA_SECRET_KEY_FILE: 'data/casa.key' }, NODE)).toThrow(/outside the data folder/);
        expect(() => readServiceConfig({ CASA_SECRETS: 'vault' }, NODE)).toThrow(ConfigError);
        expect(() => readServiceConfig({ CASA_SECRETS: 'store', CASA_SECRET_KEY_FILE: '/keys/casa.key' }, CLOUD)).toThrow(/end-to-end/);
    });

    it('default to plain HTTP on 8080 behind a reverse proxy on this machine', () => {
        const config = readServiceConfig({}, NODE);

        expect(config).toMatchObject({ front: { kind: 'proxy' }, port: 8080, listenAddress: undefined });
        expect(config.front.kind === 'proxy' && config.front.addresses).toHaveLength(3);
        expect(config.webRoot).toBe(path.resolve('www'));
    });

    it('read the proxy address, the port and the address to listen on', () => {
        const proxied = readServiceConfig({ CASA_PROXY_ADDRESSES: '192.168.1.5', CASA_PORT: '8090', CASA_LISTEN: '192.168.1.50' }, NODE);
        expect(proxied.front.kind === 'proxy' && proxied.front.addresses.map((range) => range.prefixLength)).toEqual([32]);
        expect(proxied).toMatchObject({ port: 8090, listenAddress: '192.168.1.50' });
        // What was the default before the server's own TLS was removed, and is now the only way.
        expect(readServiceConfig({ CASA_TLS: 'proxy' }, NODE).front.kind).toBe('proxy');
    });

    it('without a proxy, serve this machine only', () => {
        expect(readServiceConfig({ CASA_PROXY_ADDRESSES: 'off' }, NODE)).toMatchObject({ front: { kind: 'direct' }, listenAddress: '127.0.0.1' });
        expect(readServiceConfig({ CASA_PROXY_ADDRESSES: 'off', CASA_LISTEN: '::1' }, NODE).listenAddress).toBe('::1');
        expect(() => readServiceConfig({ CASA_PROXY_ADDRESSES: 'off', CASA_LISTEN: '0.0.0.0' }, NODE)).toThrow('only on this machine');
        expect(() => readServiceConfig({ CASA_PROXY_ADDRESSES: 'off', CASA_LISTEN: '192.168.1.50' }, NODE)).toThrow('only on this machine');
        expect(() => readServiceConfig({ CASA_PROXY_ADDRESSES: 'off' }, CLOUD)).toThrow('tilez-cloud');
    });

    it('refuse what they cannot use', () => {
        expect(() => readServiceConfig({ CASA_PORT: '70000' }, NODE)).toThrow('CASA_PORT');
        expect(() => readServiceConfig({ CASA_PROXY_ADDRESSES: 'proxy.test' }, NODE)).toThrow('CASA_PROXY_ADDRESSES');
    });

    it('refuse the settings that made it serve HTTPS itself, rather than serve plain HTTP instead', () => {
        expect(() => readServiceConfig({ CASA_TLS: 'own' }, NODE)).toThrow(ConfigError);
        expect(() => readServiceConfig({ CASA_TLS: 'own' }, NODE)).toThrow('CASA_TLS: the server has no TLS of its own any more');
        expect(() => readServiceConfig({ CASA_TLS_CERT: 'c.pem', CASA_TLS_KEY: 'k.pem' }, NODE)).toThrow('CASA_TLS_CERT, CASA_TLS_KEY:');
    });

    it('only name the settings of the removed TLS that did nothing behind a proxy, and start', () => {
        expect(readServiceConfig({}, NODE).unused).toEqual([]);
        // As an older hub had it, behind a reverse proxy.
        const config = readServiceConfig({ CASA_HOSTNAMES: 'homehub.lan', CASA_CERTIFICATE_PORT: 'off' }, NODE);
        expect(config.unused.map((setting) => setting.name)).toEqual(['CASA_CERTIFICATE_PORT', 'CASA_HOSTNAMES']);
        expect(config.front.kind).toBe('proxy');
    });
});

describe('the home network served directly (CASA_HOME_NETWORK)', () => {
    it('is on for a hub unless switched off, and never on tilez-cloud', () => {
        expect(readServiceConfig({}, NODE).front).toMatchObject({ kind: 'proxy', homeNetwork: true });
        expect(readServiceConfig({ CASA_HOME_NETWORK: 'off' }, NODE).front).toMatchObject({ kind: 'proxy', homeNetwork: false });
        expect(() => readServiceConfig({ CASA_HOME_NETWORK: 'yes' }, NODE)).toThrow('CASA_HOME_NETWORK');
        expect(readServiceConfig({}, CLOUD).front).toMatchObject({ kind: 'proxy', homeNetwork: false });
        expect(() => readServiceConfig({ CASA_HOME_NETWORK: 'on' }, CLOUD)).toThrow('CASA_HOME_NETWORK');
    });
});

describe('CASA_PAIRING and CASA_USERS (hub-pairing.md HP-6, HP-10)', () => {
    it('do nothing any more, and are named in the log with why, whatever their value', () => {
        expect(readServiceConfig({ CASA_PAIRING: 'home', CASA_USERS: 'on' }, NODE).unused).toEqual([
            { name: 'CASA_PAIRING', why: 'any more: pairing is set on the admin page' },
            { name: 'CASA_USERS', why: 'any more: the hub has one admin password, set on its admin page' },
        ]);
        expect(readServiceConfig({ CASA_PAIRING: 'open' }, CLOUD).unused).toEqual([{ name: 'CASA_PAIRING', why: 'on tilez-cloud: it pairs with codes' }]);
        expect(readServiceConfig({}, NODE).unused).toEqual([]);
    });
});

describe('the server\'s kind (casa-server CS-2)', () => {
    it('is the app\'s', () => {
        expect(readServiceConfig({}, NODE).kind).toBe('tilez-hub');
        expect(readServiceConfig({}, CLOUD).kind).toBe('tilez-cloud');
    });

    it('stops at a CASA_PROFILE of another kind, so that a wrong deploy does not run', () => {
        expect(() => readServiceConfig({ CASA_PROFILE: 'public-server' }, NODE)).toThrow('CASA_PROFILE=public-server: this is tilez-hub, not tilez-cloud');
        expect(() => readServiceConfig({ CASA_PROFILE: 'local-admin' }, CLOUD)).toThrow('this is tilez-cloud, not tilez-hub');
        expect(() => readServiceConfig({ CASA_PROFILE: 'tilez-hub' }, CLOUD)).toThrow('CASA_PROFILE');
        expect(() => readServiceConfig({ CASA_PROFILE: 'tiny-store' }, NODE)).toThrow('CASA_PROFILE');
    });

    it('names a CASA_PROFILE of its own kind as doing nothing, and starts', () => {
        expect(readServiceConfig({ CASA_PROFILE: 'local-admin' }, NODE).unused.map((setting) => setting.name)).toEqual(['CASA_PROFILE']);
        expect(readServiceConfig({ CASA_PROFILE: 'public-server' }, CLOUD).unused.map((setting) => setting.name)).toEqual(['CASA_PROFILE']);
        expect(readServiceConfig({ CASA_PROFILE: 'tilez-cloud' }, CLOUD).unused.map((setting) => setting.name)).toEqual(['CASA_PROFILE']);
    });

    it('names the settings of modules the app does not have, with why', () => {
        const config = readServiceConfig({ CASA_BRIDGE: 'off', CASA_PORT: '8080' }, { ...CLOUD, notHere: { CASA_BRIDGE: 'on tilez-cloud', CASA_MDNS: 'on tilez-cloud' } });

        expect(config.unused).toEqual([{ name: 'CASA_BRIDGE', why: 'on tilez-cloud' }]);
    });
});

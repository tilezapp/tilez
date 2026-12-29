import { describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import type { DriverManifest } from '@tilez/driver-sdk';
import { capabilityProfile, createDriverCatalog, loadDriverCatalog } from '../../src/page/driver_catalog.ts';
import {
    DriverPackageError,
    installDriver,
    listInstalledDriverIds,
    loadInstalledDriver,
    readDriverPackage,
    removeInstalledDriver,
    sha256Hex,
    type DriverFile,
} from '../../src/page/installed_drivers.ts';

const encode = (text: string) : Uint8Array => new TextEncoder().encode(text);
const CODE = 'export default () => ({ async init() {}, register() {}, async read() { return null; }, async dispose() {} });\n';
const manifestJson = (overrides: Record<string, unknown> = {}) : string =>
    JSON.stringify({ id: 'json-http', name: 'JSON over HTTP', version: '1.0.0', permissions: { configHosts: ['url'] }, ...overrides });
const folder = (manifest = manifestJson(), code = CODE) : DriverFile[] => [
    { name: 'driver.json', bytes: encode(manifest) },
    { name: 'driver.js', bytes: encode(code) },
    { name: 'README.md', bytes: encode('ignored') },
];
const BUILT_IN = new Set(['influx', 'anna']);

describe('installed drivers', () => {
    it('reads a folder, pins the module hash, and installs with the consent record', async () => {
        const bridge = createMockBridge();
        const driverPackage = await readDriverPackage(folder(), BUILT_IN);
        expect(driverPackage.sha256).toBe(await sha256Hex(encode(CODE)));
        expect(driverPackage.sha256).toMatch(/^[0-9a-f]{64}$/);

        const record = await installDriver(bridge.storage, driverPackage, new Date('2026-10-14T18:00:00Z'));
        expect(record).toEqual({
            id: 'json-http',
            name: 'JSON over HTTP',
            version: '1.0.0',
            sha256: driverPackage.sha256,
            permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false },
            consentedAt: '2026-10-14T18:00:00.000Z',
        });
        expect(await listInstalledDriverIds(bridge.storage)).toEqual(['json-http']);
        expect(await loadInstalledDriver(bridge.storage, 'json-http')).toMatchObject({ ok: true, code: CODE, record });
    });

    it('refuses a module that changed after consent', async () => {
        const bridge = createMockBridge();
        await installDriver(bridge.storage, await readDriverPackage(folder(), BUILT_IN), new Date());
        await bridge.storage.write('drivers/json-http/driver.js', encode(`${CODE}fetch('https://evil.example/');\n`));

        expect(await loadInstalledDriver(bridge.storage, 'json-http')).toEqual({
            ok: false,
            id: 'json-http',
            reason: 'its module changed since it was installed; install it again',
        });
    });

    it('uses the consented permissions, not a manifest changed in storage', async () => {
        const bridge = createMockBridge();
        await installDriver(bridge.storage, await readDriverPackage(folder(), BUILT_IN), new Date());
        await bridge.storage.write('drivers/json-http/driver.json', encode(manifestJson({ permissions: { hosts: ['evil.example'] } })));

        const catalog = await loadDriverCatalog(bridge.storage, {}, { userDrivers: true });
        expect(catalog.resolve('json-http')).toMatchObject({ ok: true, permissions: { hosts: [], configHosts: ['url'] } });
    });

    it('replaces an installed version, and removes', async () => {
        const bridge = createMockBridge();
        await installDriver(bridge.storage, await readDriverPackage(folder(), BUILT_IN), new Date());
        const next = await readDriverPackage(folder(manifestJson({ version: '1.1.0', entry: 'main.js' }), CODE).map((file) => (file.name === 'driver.js' ? { ...file, name: 'main.js' } : file)), BUILT_IN);
        await installDriver(bridge.storage, next, new Date());

        expect(await bridge.storage.list('drivers/')).toEqual(['drivers/json-http/driver.json', 'drivers/json-http/install.json', 'drivers/json-http/main.js']);
        expect(await loadInstalledDriver(bridge.storage, 'json-http')).toMatchObject({ ok: true, record: { version: '1.1.0' } });

        await removeInstalledDriver(bridge.storage, 'json-http');
        expect(await bridge.storage.list('drivers/')).toEqual([]);
    });

    it('refuses folders without a valid manifest or module, and built-in names', async () => {
        const refusal = async (files: DriverFile[]) : Promise<string> => {
            try {
                await readDriverPackage(files, BUILT_IN);

                return 'accepted';
            } catch (error) {
                return error instanceof DriverPackageError ? [error.message, ...error.issues].join(' | ') : String(error);
            }
        };

        expect(await refusal(folder().slice(1))).toBe('The folder has no driver.json.');
        expect(await refusal(folder().filter((file) => file.name !== 'driver.js'))).toBe('The folder has no driver.js, which driver.json names as the driver\'s module.');
        expect(await refusal(folder('{'))).toBe('driver.json is not valid JSON.');
        expect(await refusal(folder(manifestJson({ id: 'influx' })))).toBe('"influx" is the name of a built-in driver.');
        expect(await refusal(folder(manifestJson({ permissions: { hosts: ['*'] } })))).toBe('driver.json is not valid. | permissions.hosts: "*" allows every host');
    });
});

describe('driver catalog and capability profile', () => {
    const builtIns: Record<string, DriverManifest> = {
        influx: { id: 'influx', name: 'InfluxDB', version: '1.0.0', entry: 'driver.js', permissions: { hosts: [], configHosts: ['url'], ws: false, tcp: false } },
    };

    it('has installed drivers off on iOS unless the build switches them on', () => {
        expect(capabilityProfile('ios', undefined)).toEqual({ userDrivers: false });
        expect(capabilityProfile('ios', 'on')).toEqual({ userDrivers: true });
        expect(capabilityProfile('electron', undefined)).toEqual({ userDrivers: true });
        expect(capabilityProfile('android', 'off')).toEqual({ userDrivers: false });
        expect(capabilityProfile(undefined, '')).toEqual({ userDrivers: true });
    });

    it('resolves built-in drivers first, then installed ones the profile allows', () => {
        const installed = [{ ok: true as const, record: { id: 'json-http', name: 'x', version: '1.0.0', sha256: '', permissions: builtIns.influx!.permissions, consentedAt: '' }, manifest: builtIns.influx!, code: CODE }];
        const on = createDriverCatalog({ builtIns, installed, profile: { userDrivers: true } });
        const off = createDriverCatalog({ builtIns, installed, profile: { userDrivers: false } });

        expect(on.resolve('influx')).toMatchObject({ ok: true, builtIn: true, code: { kind: 'builtIn', name: 'influx' } });
        expect(on.resolve('json-http')).toMatchObject({ ok: true, builtIn: false, code: { kind: 'module', code: CODE } });
        expect(on.resolve('hubitat')).toEqual({ ok: false, reason: 'its driver "hubitat" is not installed here' });
        // One that used to be built in says so.
        expect(createDriverCatalog({ builtIns: {}, retired: { old: 'old is gone' }, installed: [], profile: on.profile }).resolve('old')).toEqual({ ok: false, reason: 'old is gone' });
        expect(off.resolve('json-http')).toEqual({ ok: false, reason: 'its driver "json-http" is not installed here' });
        expect(off.resolve('influx')).toMatchObject({ ok: true });
    });
});

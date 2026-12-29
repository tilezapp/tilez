import { describe, expect, it } from 'vitest';
import type { DataSource, HostFetchInit } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import { UCONNECT_BRANDS, UCONNECT_VALUES, UconnectDriver, carCommand, signAws } from '../src/uconnect.ts';

// The Uconnect driver (docs/specs/uconnect-driver.md), on a fake cloud answering in the API's format
// (py-uconnect's docs/API.md; the values are made up: a Fiat 500e, charging).

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) : RecordedResponse => ({ status, body: JSON.stringify(body), headers });
const VIN = 'ZFATEST0000000001';
const UID = 'uid-123';

const VEHICLES = {
    userid: UID,
    vehicles: [{
        vin: VIN,
        nickname: 'Cinquino',
        make: 'FIAT',
        model: '500e',
        modelDescription: 'Nuova 500',
        year: 2023,
        sdp: 'IGNITE',
        services: [
            { service: 'CNOW2', serviceEnabled: true },
            { service: 'DEEPREFRESH2', serviceEnabled: true },
            { service: 'ROPRECOND', serviceEnabled: true },
            { service: 'ROPRECOND_OFF', serviceEnabled: true },
            { service: 'REON', serviceEnabled: false },
        ],
    }],
};
const STATUS = {
    timestamp: 1792745651000,
    vehicleInfo: {
        batteryInfo: { batteryVoltage: { unit: 'volts', value: '14.6' } },
        fuel: { distanceToEmpty: { unit: 'km', value: null }, fuelAmountLevel: null },
        odometer: { odometer: { unit: 'km', value: '12345' } },
    },
    evInfo: {
        battery: { chargingLevel: 'LEVEL_2', chargingStatus: 'CHARGING', distanceToEmpty: { unit: 'km', value: '182' }, plugInStatus: true, stateOfCharge: 71, timeToFullyChargeL2: 95, timeToFullyChargeL3: 40, totalRange: 182 },
    },
};
const REMOTE = { hvac: { status: 'OFF', temperature: { unit: 'C', value: 21 } } };

interface Call {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: unknown;
}

function cloud(answer?: (call: Call) => RecordedResponse | undefined, config: Json = { email: 'me@example.com', password: 'secret', pin: '1234' }) {
    const calls: Call[] = [];
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.uconnect,
        config,
        http: (url: string, init: HostFetchInit) => {
            const call = { method: init.method ?? 'GET', url, headers: init.headers ?? {}, body: init.body ? JSON.parse(String(init.body)) : undefined };
            calls.push(call);
            const special = answer?.(call);
            if (special) {
                return special;
            }
            if (url.includes('accounts.webSdkBootstrap')) return json({ statusCode: 200, errorCode: 0 }, 200, { 'set-cookie': 'gmid=gm1; Path=/; Expires=Thu, 01-Jan-2027 00:00:00 GMT, ucid=uc1; Path=/' });
            if (url.includes('accounts.login')) return json({ statusCode: 200, errorCode: 0, UID, sessionInfo: { login_token: 'lt' } });
            if (url.includes('accounts.getJWT')) return json({ statusCode: 200, errorCode: 0, id_token: 'jwt' });
            if (url.includes('/v2/cognito/identity/token')) return json({ IdentityId: 'eu-west-1:id', Token: 'cognito-token' });
            if (url.startsWith('https://cognito-identity.')) return json({ Credentials: { AccessKeyId: 'AKID', SecretKey: 'SECRET', SessionToken: 'SESSION', Expiration: Math.floor(Date.now() / 1000) + 3600 } });
            if (url.includes('/pin/authenticate/')) return json({ token: 'pin-token', expiry: 300000 });
            if (url.includes('/vehicles/?')) return json(VEHICLES);
            if (url.endsWith(`/vehicles/${VIN}/status/`)) return json(STATUS);
            if (url.endsWith(`/vehicles/${VIN}/remote/status/`)) return json(REMOTE);
            if (call.method === 'POST' && url.includes(`/vehicles/${VIN}/`)) return json({ correlationId: 'c-1', responseStatus: 'pending' });
            return { status: 404, body: '' };
        },
    });

    return { test, calls };
}

async function started(answer?: (call: Call) => RecordedResponse | undefined, config?: Json) {
    const { test, calls } = cloud(answer, config);
    const driver = new UconnectDriver();
    await driver.init(config ?? { email: 'me@example.com', password: 'secret', pin: '1234' }, test.host);

    return { driver, test, calls };
}

const source = (id: string, options: Json = {}) : DataSource => ({ id, vehicle: VIN, ...options });

describe('uconnect: signing (AWS Signature Version 4)', () => {
    // Expected: py-uconnect's own sigv4.sign() with the same inputs (run 2026-10-23).
    const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', sessionToken: 'session-token-example' };
    const headers = { 'Content-Type': 'application/json', 'x-api-key': '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i', 'locale': 'de_de' };
    const now = Date.parse('2026-10-23T10:15:00Z');

    it('signs a GET with a query as py-uconnect does', () => {
        expect(signAws('GET', 'https://channels.sdpr-01.fcagcv.com/v4/accounts/abc123/vehicles/?stage=ALL&sdp=ALL&brand=FIAT', headers, '', credentials, 'eu-west-1', 'execute-api', now)).toEqual({
            'X-Amz-Date': '20261023T101500Z',
            'X-Amz-Security-Token': 'session-token-example',
            'Authorization': 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261023/eu-west-1/execute-api/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=52cbda17dc42b8826c2b108af258ff7f9c2c8bd738a1966ec0d6bab7d70eae85',
        });
    });

    it('signs a POST with a body as py-uconnect does', () => {
        expect(signAws('POST', 'https://channels.sdpr-01.fcagcv.com/v1/accounts/abc123/vehicles/ZFA123/remote/', headers, '{"command":"ROPRECOND","pinAuth":"tok"}', credentials, 'eu-west-1', 'execute-api', now).Authorization)
            .toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261023/eu-west-1/execute-api/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=bef3bd246afa86faf51b8fc6a0cd368905339c58af2e534944629179875e4dcc');
    });
});

describe('uconnect: pieces', () => {
    it('picks each command by the car\'s services', () => {
        const services = (...names: string[]) => new Set(names);

        expect(carCommand('startCharging', services('CNOW2'))).toEqual({ name: 'START_CHARGE', path: 'ev/chargenow/', version: 'v4' });
        expect(carCommand('startCharging', services('CNOW'))).toEqual({ name: 'CNOW', path: 'ev/chargenow/', version: 'v1' });
        expect(carCommand('startCharging', services())).toBeUndefined();
        expect(carCommand('climateOn', services('ROPRECOND', 'REON'))?.name).toBe('ROPRECOND');
        expect(carCommand('climateOn', services('REON'))?.name).toBe('REON');
        expect(carCommand('climateOff', services('ROHVACOFF'))).toEqual({ name: 'ROHVACOFF', path: 'remote/', version: 'v2' });
        expect(carCommand('refresh', services('DEEPREFRESH2'))).toEqual({ name: 'DEEPREFRESH', path: 'ev/', version: 'v2' });
        expect(carCommand('stopCharging', services('CNOW2'))).toBeUndefined();
    });

    it('reads every value from the status, none where the car has none', () => {
        const values = Object.fromEntries(Object.entries(UCONNECT_VALUES).map(([name, spec]) => [name, spec.read(STATUS, REMOTE)]));

        expect(values).toEqual({ soc: 71, charging: true, chargingStatus: 'CHARGING', pluggedIn: true, range: 182, timeToFull: 95, fuel: null, fuelRange: null, odometer: 12345, battery12V: 14.6, climate: false, updated: 1792745651000 });
        expect(UCONNECT_VALUES.climate!.read(STATUS, undefined)).toBeNull();
        // The cloud's "null" texts (seen on a Junior Elettrica, 2026-10-23) are no value.
        const nulls = { evInfo: { battery: { chargingStatus: 'null', stateOfCharge: 'null', distanceToEmpty: { value: 'null' } } } };
        expect([UCONNECT_VALUES.chargingStatus!.read(nulls, undefined), UCONNECT_VALUES.charging!.read(nulls, undefined), UCONNECT_VALUES.soc!.read(nulls, undefined), UCONNECT_VALUES.range!.read(nulls, undefined)]).toEqual([null, null, null, null]);
    });

    it('knows the brands and their regions, and reaches only their hosts', () => {
        expect(Object.keys(UCONNECT_BRANDS)).toHaveLength(17);
        expect(UCONNECT_BRANDS.FIAT_EU).toMatchObject({ region: 'eu-west-1', loginUrl: 'https://loginmyuconnect.fiat.com' });
        const hosts = BUILT_IN_MANIFESTS.uconnect.permissions.hosts;
        for (const brand of Object.values(UCONNECT_BRANDS)) {
            expect(hosts).toContain(brand.loginUrl.replace('https://', ''));
        }
        expect(hosts).toEqual(expect.arrayContaining(['*.fcagcv.com', 'cognito-identity.eu-west-1.amazonaws.com', 'cognito-identity.us-east-1.amazonaws.com']));
    });
});

describe('uconnect: the driver', () => {
    it('logs in through Gigya, the token exchange and Cognito, carrying Gigya\'s cookies, then signs every vehicle request', async () => {
        const { driver, calls } = await started();
        await driver.refresh([source('soc', { value: 'soc' })]);

        expect(calls.map((call) => call.url.replace(/\?.*/, '').replace(/^https:\/\/[^/]+/, ''))).toEqual([
            '/accounts.webSdkBootstrap', '/accounts.login', '/accounts.getJWT', '/v2/cognito/identity/token', '/',
            `/v4/accounts/${UID}/vehicles/`, `/v3/accounts/${UID}/vehicles/${VIN}/status/`, `/v1/accounts/${UID}/vehicles/${VIN}/remote/status/`,
        ]);
        // Cars of every brand: one account can hold several.
        expect(calls[5]!.url).toMatch(/\/vehicles\/\?stage=ALL&sdp=ALL&brand=ALL$/);
        expect(calls[1]!.headers.Cookie).toBe('gmid=gm1; ucid=uc1');
        expect(calls[3]!.body).toEqual({ gigya_token: 'jwt' });
        expect(calls[3]!.headers['x-api-key']).toBe(UCONNECT_BRANDS.FIAT_EU!.api.key);
        expect(calls[6]!.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/eu-west-1\/execute-api\/aws4_request/);
        expect(calls[6]!.headers['X-Amz-Security-Token']).toBe('SESSION');
        expect((await driver.read(source('soc', { value: 'soc' })))?.[0]?.value).toBe(71);
    });

    it('logs in once while the credentials last', async () => {
        const { driver, calls } = await started();
        await driver.refresh([source('soc', { value: 'soc' })]);
        await driver.refresh([source('range', { value: 'range' })]);

        expect(calls.filter((call) => call.url.includes('accounts.login'))).toHaveLength(1);
    });

    it('starts charging and switches climate with a PIN token, by the car\'s services', async () => {
        const { driver, calls } = await started();
        calls.length = 0;

        expect(await driver.command('startCharging', undefined, source('soc', { value: 'soc' }))).toBe(true);
        const pin = calls.find((call) => call.url.includes('/pin/authenticate/'))!;
        expect(pin.url).toBe(`https://mfa.fcl-01.fcagcv.com/v1/accounts/${UID}/ignite/pin/authenticate/`);
        expect(pin.body).toEqual({ pin: 'MTIzNA==' });
        expect(calls.at(-1)).toMatchObject({ method: 'POST', url: `https://channels.sdpr-01.fcagcv.com/v4/accounts/${UID}/vehicles/${VIN}/ev/chargenow/`, body: { command: 'START_CHARGE', pinAuth: 'pin-token' } });

        expect(await driver.command('on', undefined, source('climate', { value: 'climate' }))).toBe(true);
        expect(calls.at(-1)!.body).toEqual({ command: 'ROPRECOND', pinAuth: 'pin-token' });
        // The PIN token is kept.
        expect(calls.filter((call) => call.url.includes('/pin/authenticate/'))).toHaveLength(1);
        expect(await driver.command('stopCharging', undefined, source('soc'))).toBe(false);
    });

    it('offers the commands the car has; a climate source on and off too', async () => {
        const { driver } = await started();

        expect((await driver.describeSource({ vehicle: VIN, value: 'climate' })).commands.map((command) => command.name)).toEqual(['startCharging', 'climateOn', 'climateOff', 'refresh', 'on', 'off']);
        expect((await driver.choices('vehicle', {}))[0]).toMatchObject({ value: VIN, label: 'Cinquino', detail: 'FIAT · Nuova 500 · 2023' });
    });

    it('says a wrong login, a missing or locked PIN, and a command the car does not offer', async () => {
        const wrong = await started((call) => (call.url.includes('accounts.login') ? json({ statusCode: 403, errorCode: 403042, errorMessage: 'Invalid LoginID' }) : undefined));
        expect(await wrong.driver.test()).toEqual({ ok: false, reason: 'The login or password is wrong.' });

        const noPin = await started(undefined, { email: 'me@example.com', password: 'secret' });
        await expect(noPin.driver.command('climateOn', undefined, source('x'))).rejects.toThrow('Commands need the Uconnect PIN in the connection.');

        const locked = await started((call) => (call.url.includes('/pin/authenticate/') ? { status: 423, body: '' } : undefined));
        await expect(locked.driver.command('climateOn', undefined, source('x'))).rejects.toThrow('The PIN is locked');
        await expect(locked.driver.command('climateOn', undefined, source('x'))).rejects.toThrow('The PIN is locked');
        expect(locked.calls.filter((call) => call.url.includes('/pin/authenticate/'))).toHaveLength(1);

        // A wrong PIN is tried once: a few wrong tries would lock it.
        const wrongPin = await started((call) => (call.url.includes('/pin/authenticate/') ? { status: 401, body: '' } : undefined));
        await expect(wrongPin.driver.command('climateOn', undefined, source('x'))).rejects.toThrow('The PIN is wrong: correct it in the connection.');
        await expect(wrongPin.driver.command('climateOff', undefined, source('x'))).rejects.toThrow('The PIN is wrong');
        expect(wrongPin.calls.filter((call) => call.url.includes('/pin/authenticate/'))).toHaveLength(1);

        const plain = await started((call) => (call.url.includes('/vehicles/?') ? json({ vehicles: [{ ...VEHICLES.vehicles[0], services: [] }] }) : undefined));
        await expect(plain.driver.command('startCharging', undefined, source('x'))).rejects.toThrow('This car does not offer "Start charging".');
    });

    it('tests the connection by listing the cars', async () => {
        const { driver } = await started();

        expect(await driver.test()).toEqual({ ok: true, detail: 'Logged in: Cinquino.' });
        // Without a nickname, by its model's name, not its code.
        const plain = await started((call) => (call.url.includes('/vehicles/?') ? json({ vehicles: [{ ...VEHICLES.vehicles[0], nickname: '', model: '627', modelDescription: 'Junior Elettrica' }] }) : undefined));
        expect(await plain.driver.test()).toEqual({ ok: true, detail: 'Logged in: Junior Elettrica.' });
    });
});

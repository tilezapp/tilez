import {
    describeValue,
    type Choice,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type HostResponse,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { bytesToBase64, cookieHeader as cookieHeaderOf, cookiesOf, hmacSha256, sha256, toHex, utf8Encode } from '@tilez/util';

// Fiat-family cars through the Uconnect cloud (docs/specs/uconnect-driver.md): Fiat, Jeep, Alfa Romeo,
// Maserati, Chrysler, Dodge and Ram. There is no public documentation; this follows py-uconnect
// (https://github.com/hass-uconnect/py-uconnect, Apache-2.0), written from the official apps, whose
// brand table (login sites, the web portal's keys) is copied here.
//
// - Login: Gigya (email, password) → a JWT → a Cognito identity → temporary AWS credentials (about an
//   hour). Every vehicle request is signed with AWS Signature Version 4.
// - Commands need a PIN token from the MFA service, kept until it expires.
// - Readings are the cloud's last report of the car, every 10 minutes; a deep refresh that wakes the
//   car is a command (UC-8).

type Json = Record<string, unknown>;

interface Endpoint {
    readonly url: string;
    readonly key: string;
}

export interface UconnectBrand {
    /** The AWS region of the identity pool and the API. */
    readonly region: string;
    readonly loginKey: string;
    readonly loginUrl: string;
    readonly tokenUrl: string;
    readonly api: Endpoint;
    readonly mfa: Endpoint;
    readonly locale: string;
}

/** py-uconnect's `brands.py`, as of 2026-10-23 (without its vehicle-list filter: see `#listVehicles`). */
export const UCONNECT_BRANDS: Readonly<Record<string, UconnectBrand>> = {
    FIAT_EU: { region: 'eu-west-1', loginKey: '3_mOx_J2dRgjXYCdyhchv3b5lhi54eBcdCTX4BI8MORqmZCoQWhA0mV2PTlptLGUQI', loginUrl: 'https://loginmyuconnect.fiat.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    FIAT_US: { region: 'us-east-1', loginKey: '3_WfFvlZJwcSdOD0LFQCngUV3W390R4Yshpuq3RsZvnV4VG0c9Q6R0RtDwcXc8dTrI', loginUrl: 'https://login-us.fiat.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    FIAT_ASIA: { region: 'eu-west-1', loginKey: '4_YAQNaPqdPEUbbzhvhunKAA', loginUrl: 'https://login-iap.fiat.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    FIAT_CANADA: { region: 'us-east-1', loginKey: '3_Ii2kSgQm4ljy19LIZeLwa76OlmWbpSa8w3aSP5VJdx19tub3oWxsFR-HEusDnUEh', loginUrl: 'https://login-stage-us.fiat.com', tokenUrl: 'https://authz.sdpr-02.prep.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.prep.fcagcv.com', key: 'lHBEtsqT1Y5oKvzhvA9KW6rkirU3ZtGf44jTIiQV' }, locale: 'en_us' },
    ALFA_ROMEO_US_CANADA: { region: 'us-east-1', loginKey: '3_FSxGyaktviayTDRcgp9r9o2KjuFSrHT13wWNN9zPrvAGUCoXPDqoIPOwlBUhck4A', loginUrl: 'https://login-us.alfaromeo.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    ALFA_ROMEO_ASIA: { region: 'eu-west-1', loginKey: '4_PSQeADnQ4p5XOaDgT0B5pA', loginUrl: 'https://login-iap.alfaromeo.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    ALFA_ROMEO_EU: { region: 'eu-west-1', loginKey: '3_h8sj2VQI-KYXiunPq9a1QuAA4yWkY0r5AD1u8A8B1RPn_Cvl54xcoc2-InH5onJ1', loginUrl: 'https://login.alfaromeo.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    CHRYSLER_CANADA: { region: 'us-east-1', loginKey: '3_gdhu-ur4jc2hEryDMnF4YPELkjzSi-invZTjop4isZu4ReHodVcuL44u93cOUqMC', loginUrl: 'https://login-stage-us.chrysler.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    CHRYSLER_US: { region: 'us-east-1', loginKey: '3_cv4AzHkJh48-cqwaf_Ahcg1HnsmQqz1lm0sOdVdHW5FjT3m6SyywywOBaskBQqwn', loginUrl: 'https://login-us.chrysler.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    MASERATI_EU: { region: 'eu-west-1', loginKey: '3_rNbVuhn2gIt3BnLjlGsJcMo26Lft3avDne_FLRT34Dy_9OxHtCVOnplwY436lGZa', loginUrl: 'https://login.maserati.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    MASERATI_ASIA: { region: 'eu-west-1', loginKey: '4_uwF-in6KF-aMbEkPAb-fOg', loginUrl: 'https://accounts.au1.gigya.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    MASERATI_US_CANADA: { region: 'us-east-1', loginKey: '3_nShL4-O7IL0OGqroO8AzwiRU0-ZHcBZ4TLBrh5MORusMo5XYxhCLXPYfjI4OOLOy', loginUrl: 'https://login-us.maserati.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    JEEP_EU: { region: 'eu-west-1', loginKey: '3_ZvJpoiZQ4jT5ACwouBG5D1seGEntHGhlL0JYlZNtj95yERzqpH4fFyIewVMmmK7j', loginUrl: 'https://login.jeep.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    JEEP_US: { region: 'us-east-1', loginKey: '3_5qxvrevRPG7--nEXe6huWdVvF5kV7bmmJcyLdaTJ8A45XUYpaR398QNeHkd7EB1X', loginUrl: 'https://login-us.jeep.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    JEEP_ASIA: { region: 'eu-west-1', loginKey: '4_zqGYHC7rM8RCHHl4YFDebA', loginUrl: 'https://login-iap.jeep.com', tokenUrl: 'https://authz.sdpr-01.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-01.fcagcv.com', key: '2wGyL6PHec9o1UeLPYpoYa1SkEWqeBur9bLsi24i' }, mfa: { url: 'https://mfa.fcl-01.fcagcv.com', key: 'JWRYW7IYhW9v0RqDghQSx4UcRYRILNmc8zAuh5ys' }, locale: 'de_de' },
    DODGE_US: { region: 'us-east-1', loginKey: '4_dSRvo6ZIpp8_St7BF9VHGA', loginUrl: 'https://login-us.dodge.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
    RAM_US: { region: 'us-east-1', loginKey: '3_7YjzjoSb7dYtCP5-D6FhPsCciggJFvM14hNPvXN9OsIiV1ujDqa4fNltDJYnHawO', loginUrl: 'https://login-us.ramtrucks.com', tokenUrl: 'https://authz.sdpr-02.fcagcv.com/v2/cognito/identity/token', api: { url: 'https://channels.sdpr-02.fcagcv.com', key: 'OgNqp2eAv84oZvMrXPIzP8mR8a6d9bVm1aaH9LqU' }, mfa: { url: 'https://mfa.fcl-02.fcagcv.com', key: 'fNQO6NjR1N6W0E5A6sTzR3YY4JGbuPv48Nj9aZci' }, locale: 'en_us' },
};

const REQUEST_TIMEOUT_MS = 20_000;
/** The login is done again this long before the AWS credentials expire (UC-2). */
const RENEW_MARGIN_MS = 5 * 60_000;
/** After a command, the status is read again after these (UC-9). */
const FOLLOW_UP_MS = [30_000, 90_000];
/** Saving the connection starts the driver again, which tries the PIN again. */
const PIN_REFUSED = 'The PIN is wrong: correct it in the connection. It is not tried again until then, since a few wrong tries lock it.';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GIGYA_PARAMS = { targetEnv: 'jssdk', loginMode: 'standard', sdk: 'js_latest', authMode: 'cookie', sdkBuild: '12234', format: 'json' };
const JWT_FIELDS = 'profile.firstName,profile.lastName,profile.email,country,locale,data.disclaimerCodeGSDP';

const isRecord = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
// The cloud writes missing values as the text "null" (`"batteryStatus": "null"`): none, too.
const optionalString = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' && value.trim() !== 'null' ? value.trim() : undefined);
const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));
const numberOf = (value: unknown) : number | undefined => {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
};
const at = (node: unknown, ...path: string[]) : unknown => path.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), node);

class UconnectError extends Error {}

// ---- AWS Signature Version 4 -------------------------------------------------------------------------

export interface AwsCredentials {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly sessionToken?: string | undefined;
}

/** RFC 3986 encoding, as AWS wants it: everything but unreserved characters. */
const awsEncode = (text: string) : string => encodeURIComponent(text).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

/** `20261023T101500Z` and `20261023` for a moment. */
const amzDates = (now: number) : [string, string] => {
    const iso = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return [iso, iso.slice(0, 8)];
};

/**
 * The headers that sign a request (AWS Signature Version 4, as py-uconnect's `sigv4.sign`): `host`
 * and every `x-amz-*` header are signed. `url` is the exact URL sent.
 */
export function signAws(method: string, url: string, headers: Readonly<Record<string, string>>, body: string, credentials: AwsCredentials, region: string, service: string, now: number) : Record<string, string> {
    const [amzDate, dateStamp] = amzDates(now);
    const match = /^https?:\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?/i.exec(url);
    const host = match?.[1] ?? '';
    const path = match?.[2] || '/';
    const query = match?.[3] ?? '';
    const added: Record<string, string> = { 'X-Amz-Date': amzDate, ...(credentials.sessionToken ? { 'X-Amz-Security-Token': credentials.sessionToken } : {}) };

    const signed: Record<string, string> = { host };
    for (const [name, value] of [...Object.entries(headers), ...Object.entries(added)]) {
        if (name.toLowerCase().startsWith('x-amz-')) {
            signed[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ');
        }
    }
    const names = Object.keys(signed).sort();
    const canonicalQuery = query === ''
        ? ''
        : query
            .split('&')
            .map((pair) => pair.split('=').map((part) => awsEncode(decodeURIComponent(part.replace(/\+/g, ' ')))) as [string, string?])
            .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : (x ?? '') < (y ?? '') ? -1 : 1))
            .map(([name, value]) => `${name}=${value ?? ''}`)
            .join('&');
    // The path as sent, already encoded; only what is not yet encoded is (py-uconnect: quote(path, safe="/~")).
    const canonicalPath = path.split('/').map((segment) => awsEncode(decodeURIComponent(segment))).join('/');
    const canonicalRequest = [method.toUpperCase(), canonicalPath, canonicalQuery, names.map((name) => `${name}:${signed[name]}\n`).join(''), names.join(';'), toHex(sha256(body))].join('\n');
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, toHex(sha256(canonicalRequest))].join('\n');
    let key = hmacSha256(`AWS4${credentials.secretAccessKey}`, dateStamp);
    for (const part of [region, service, 'aws4_request']) {
        key = hmacSha256(key, part);
    }
    added.Authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${toHex(hmacSha256(key, stringToSign))}`;

    return added;
}

// ---- What the car reports ---------------------------------------------------------------------------------

interface ValueSpec {
    readonly label: string;
    readonly gives: ValueInfo;
    /** From the status (`vehicleInfo`, `evInfo`) and the remote status (`hvac`, …). */
    readonly read: (status: Json, remote: Json | undefined) => unknown;
}

const battery = (status: Json) : Json => (isRecord(at(status, 'evInfo', 'battery')) ? (at(status, 'evInfo', 'battery') as Json) : {});

/** Minutes to full at the charger level in use (`LEVEL_2` → `timeToFullyChargeL2`); none where unknown or negative. */
function timeToFull(status: Json) : number | null {
    const level = /(\d)$/.exec(optionalString(battery(status).chargingLevel) ?? '')?.[1];
    const minutes = numberOf(level ? battery(status)[`timeToFullyChargeL${level}`] : undefined);
    return minutes !== undefined && minutes >= 0 ? minutes : null;
}

export const UCONNECT_VALUES: Readonly<Record<string, ValueSpec>> = {
    soc: { label: 'Battery', gives: { kind: 'number', unit: '%' }, read: (status) => numberOf(battery(status).stateOfCharge) ?? null },
    charging: { label: 'Charging', gives: { kind: 'onOff' }, read: (status) => (optionalString(battery(status).chargingStatus) === undefined ? null : optionalString(battery(status).chargingStatus) === 'CHARGING') },
    chargingStatus: { label: 'Charging status', gives: { kind: 'text' }, read: (status) => optionalString(battery(status).chargingStatus) ?? null },
    pluggedIn: { label: 'Plugged in', gives: { kind: 'onOff' }, read: (status) => (typeof battery(status).plugInStatus === 'boolean' ? battery(status).plugInStatus : null) },
    range: { label: 'Range', gives: { kind: 'number', unit: 'km' }, read: (status) => numberOf(at(battery(status), 'distanceToEmpty', 'value')) ?? numberOf(battery(status).totalRange) ?? null },
    timeToFull: { label: 'Time to full', gives: { kind: 'number', unit: 'min' }, read: (status) => timeToFull(status) },
    fuel: { label: 'Fuel', gives: { kind: 'number', unit: '%' }, read: (status) => numberOf(at(status, 'vehicleInfo', 'fuel', 'fuelAmountLevel')) ?? null },
    fuelRange: { label: 'Fuel range', gives: { kind: 'number', unit: 'km' }, read: (status) => numberOf(at(status, 'vehicleInfo', 'fuel', 'distanceToEmpty', 'value')) ?? null },
    odometer: { label: 'Odometer', gives: { kind: 'number', unit: 'km' }, read: (status) => numberOf(at(status, 'vehicleInfo', 'odometer', 'odometer', 'value')) ?? null },
    battery12V: { label: '12 V battery', gives: { kind: 'number', unit: 'V' }, read: (status) => numberOf(at(status, 'vehicleInfo', 'batteryInfo', 'batteryVoltage', 'value')) ?? null },
    climate: { label: 'Climate', gives: { kind: 'onOff' }, read: (_status, remote) => (optionalString(at(remote, 'hvac', 'status')) === undefined ? null : optionalString(at(remote, 'hvac', 'status')) === 'ON') },
    updated: { label: 'Last report', gives: { kind: 'number' }, read: (status) => numberOf(status.timestamp) ?? numberOf(at(status, 'vehicleInfo', 'timestamp')) ?? null },
};

// ---- Commands (UC-6 to UC-8) ---------------------------------------------------------------------------------

interface CarCommand {
    /** The API's command name. */
    readonly name: string;
    /** The path after the vehicle's, and the API version. */
    readonly path: string;
    readonly version: 'v1' | 'v2' | 'v4';
}

/** The command for one of the driver's commands, by the services the car has; undefined where it has none. */
export function carCommand(command: string, services: ReadonlySet<string>) : CarCommand | undefined {
    const remote = (name: string, version: 'v1' | 'v2' = 'v1') : CarCommand => ({ name, path: 'remote/', version });
    switch (command) {
        case 'startCharging':
            return services.has('CNOW2') ? { name: 'START_CHARGE', path: 'ev/chargenow/', version: 'v4' } : services.has('CNOW') ? { name: 'CNOW', path: 'ev/chargenow/', version: 'v1' } : undefined;
        case 'climateOn':
            return services.has('ROPRECOND') ? remote('ROPRECOND') : services.has('REON') ? remote('REON') : services.has('ROHVACON') ? remote('ROHVACON', 'v2') : undefined;
        case 'climateOff':
            return services.has('ROPRECOND_OFF') ? remote('ROPRECOND_OFF') : services.has('REOFF') ? remote('REOFF') : services.has('ROHVACOFF') ? remote('ROHVACOFF', 'v2') : undefined;
        case 'refresh':
            return services.has('DEEPREFRESH2') ? { name: 'DEEPREFRESH', path: 'ev/', version: 'v2' } : services.has('DEEPREFRESH') ? { name: 'DEEPREFRESH', path: 'ev/', version: 'v1' } : undefined;
        default:
            return undefined;
    }
}

const COMMAND_LABELS: Readonly<Record<string, string>> = { startCharging: 'Start charging', climateOn: 'Climate on', climateOff: 'Climate off', refresh: 'Refresh from the car' };

/** A car by its nickname, else its model's name ("Junior Elettrica"; `model` is a code such as 627). */
const carName = (vehicle: Json) : string => optionalString(vehicle.nickname) ?? optionalString(vehicle.modelDescription) ?? optionalString(vehicle.model) ?? String(vehicle.vin);

/** The services a car has enabled. */
const servicesOf = (vehicle: Json) : Set<string> =>
    new Set((Array.isArray(vehicle.services) ? vehicle.services : []).filter((service): service is Json => isRecord(service) && service.serviceEnabled === true).map((service) => String(service.service)));

// ---- The driver ---------------------------------------------------------------------------------------------

interface Session {
    uid: string;
    aws: AwsCredentials;
    expires: number;
}

export class UconnectDriver implements Driver {
    #host!: Host;
    #brand!: UconnectBrand;
    #email = '';
    #password = '';
    #pin: string | undefined;
    #session: Session | undefined;
    #pinToken: { token: string; expires: number } | undefined;
    #pinLocked = false;
    /** The PIN was refused: not tried again, since a few wrong tries lock it in the brand's app. */
    #pinRefused = false;
    #vehicles: Json[] | undefined;
    /** The last status and remote status of each car, by VIN. */
    #status = new Map<string, { status: Json; remote: Json | undefined }>();
    #now: () => number = () => Date.now();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const brandName = optionalString(config.brand) ?? 'FIAT_EU';
        const brand = UCONNECT_BRANDS[brandName];
        const email = optionalString(config.email);
        const password = optionalString(config.password);
        if (!brand) {
            throw new Error(`uconnect: no brand "${brandName}"`);
        }
        if (!email || !password) {
            throw new Error('uconnect: "email" and "password" are required (the brand app\'s login)');
        }

        this.#host = host;
        this.#brand = brand;
        this.#email = email;
        this.#password = password;
        this.#pin = optionalString(config.pin);
    }

    register(_source: DataSource) : void {
        // Everything a source needs is in its options.
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const byVehicle = new Map<string, DataSource[]>();
        for (const source of due) {
            const vin = optionalString(source.vehicle);
            if (vin === undefined) {
                this.#host.fail(source, 'choose a car');
                continue;
            }
            byVehicle.set(vin, [...(byVehicle.get(vin) ?? []), source]);
        }
        for (const [vin, sources] of byVehicle) {
            try {
                await this.#readStatus(vin);
                for (const source of sources) {
                    this.#host.notify(source);
                }
            } catch (error) {
                for (const source of sources) {
                    this.#host.fail(source, messageOf(error));
                }
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const vin = optionalString(source.vehicle);
        const known = vin === undefined ? undefined : this.#status.get(vin);
        if (!known) {
            return null;
        }
        const name = optionalString(source.value);
        if (name === undefined) {
            return [{ value: Object.fromEntries(Object.entries(UCONNECT_VALUES).map(([key, spec]) => [key, spec.read(known.status, known.remote)])) }];
        }
        const spec = UCONNECT_VALUES[name];

        return spec ? [{ value: spec.read(known.status, known.remote) }] : null;
    }

    async command(name: string, _arg?: unknown, source?: DataSource) : Promise<boolean> {
        const vin = optionalString(source?.vehicle);
        if (vin === undefined) {
            return false;
        }
        // A climate source also takes on and off, for a switch tile (UC-7).
        const asked = optionalString(source?.value) === 'climate' && (name === 'on' || name === 'off') ? (name === 'on' ? 'climateOn' : 'climateOff') : name;
        if (!(asked in COMMAND_LABELS)) {
            return false;
        }
        const vehicle = await this.#vehicle(vin);
        const command = carCommand(asked, servicesOf(vehicle));
        if (!command) {
            throw new UconnectError(`This car does not offer "${COMMAND_LABELS[asked]}".`);
        }

        const pinAuth = await this.#pinAuth(optionalString(vehicle.sdp)?.toLowerCase() ?? 'ignite');
        const session = await this.#login();
        const answer = await this.#api('POST', `/${command.version}/accounts/${session.uid}/vehicles/${encodeURIComponent(vin)}/${command.path}`, { command: command.name, pinAuth });
        if (!isRecord(answer) || optionalString(answer.correlationId) === undefined) {
            throw new UconnectError(`The car's cloud did not take "${COMMAND_LABELS[asked]}".`);
        }
        // The result shows in the status a little later: read it again then, without waiting (UC-9).
        void this.#followUp(vin, source!);

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'vehicle') {
            return (await this.#listVehicles()).map((vehicle) => ({
                value: String(vehicle.vin),
                label: carName(vehicle),
                // The model too where the name is a nickname.
                detail: [optionalString(vehicle.make), optionalString(vehicle.nickname) ? optionalString(vehicle.modelDescription) : undefined, numberOf(vehicle.year)].filter(Boolean).join(' · '),
                offers: ['number', 'onOff', 'text', 'record'],
            }));
        }
        if (parameter === 'value') {
            const vin = optionalString(chosen.vehicle);
            if (vin === undefined) {
                throw new Error('choose a car first');
            }
            await this.#readStatus(vin);
            const known = this.#status.get(vin)!;

            return Object.entries(UCONNECT_VALUES).map(([value, spec]) => ({ value, label: spec.label, detail: describeValue(spec.read(known.status, known.remote), spec.gives.unit), gives: spec.gives }));
        }

        return [];
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const vin = optionalString(options.vehicle);
        const name = optionalString(options.value);
        const spec = name === undefined ? undefined : UCONNECT_VALUES[name];
        const gives: ValueInfo = spec ? spec.gives : { kind: 'record' };
        if (vin === undefined) {
            return { gives, commands: [] };
        }
        const services = servicesOf(await this.#vehicle(vin));
        const commands: CommandInfo[] = Object.keys(COMMAND_LABELS)
            .filter((command) => carCommand(command, services) !== undefined)
            .map((command) => ({ name: command, label: COMMAND_LABELS[command]! }));
        if (name === 'climate' && carCommand('climateOn', services)) {
            commands.push({ name: 'on', label: 'On' }, { name: 'off', label: 'Off' });
        }

        return { gives, commands };
    }

    async test() : Promise<TestResult> {
        try {
            const vehicles = await this.#listVehicles();
            const names = vehicles.map(carName);

            return { ok: true, detail: vehicles.length === 0 ? 'Logged in; the account has no cars.' : `Logged in: ${names.join(', ')}.` };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#status.clear();
    }

    // ---- Inside ---------------------------------------------------------------------------------------

    async #followUp(vin: string, source: DataSource) : Promise<void> {
        let waited = 0;
        for (const wait of FOLLOW_UP_MS) {
            await this.#host.sleep(wait - waited);
            waited = wait;
            try {
                await this.#readStatus(vin);
                this.#host.notify(source);
            } catch (error) {
                this.#host.log(`status after a command not read: ${messageOf(error)}`);
            }
        }
    }

    async #readStatus(vin: string) : Promise<void> {
        const session = await this.#login();
        const vehicle = await this.#vehicle(vin);
        const services = servicesOf(vehicle);
        const version = services.has('CPCOOP') ? 'v4' : 'v3';
        const status = await this.#api('GET', `/${version}/accounts/${session.uid}/vehicles/${encodeURIComponent(vin)}/status/`);
        if (!isRecord(status)) {
            throw new UconnectError('The car\'s cloud sent no status.');
        }
        // The remote status (climate, doors) only where the car has climate.
        let remote: Json | undefined;
        if (carCommand('climateOn', services)) {
            try {
                const answer = await this.#api('GET', `/v1/accounts/${session.uid}/vehicles/${encodeURIComponent(vin)}/remote/status/`);
                remote = isRecord(answer) ? answer : undefined;
            } catch (error) {
                this.#host.log(`remote status not read: ${messageOf(error)}`);
            }
        }
        this.#status.set(vin, { status, remote });
    }

    async #vehicle(vin: string) : Promise<Json> {
        const found = (this.#vehicles ?? (await this.#listVehicles())).find((vehicle) => vehicle.vin === vin);
        if (!found) {
            throw new UconnectError(`The account has no car ${vin}.`);
        }

        return found;
    }

    async #listVehicles() : Promise<Json[]> {
        const session = await this.#login();
        // All brands: one account can hold cars of several, and the brand's own filter hides the others
        // (a Junior Elettrica on a Fiat login, 2026-10-23); the brand only picks the login site.
        const answer = await this.#api('GET', `/v4/accounts/${session.uid}/vehicles/?stage=ALL&sdp=ALL&brand=ALL`);
        this.#vehicles = (Array.isArray(at(answer, 'vehicles')) ? (at(answer, 'vehicles') as unknown[]) : []).filter(isRecord);

        return this.#vehicles;
    }

    /** Logged in, with AWS credentials good for at least 5 more minutes (UC-2). */
    async #login() : Promise<Session> {
        if (this.#session && this.#now() < this.#session.expires - RENEW_MARGIN_MS) {
            return this.#session;
        }
        const brand = this.#brand;
        const cookies: Record<string, string> = {};
        const gigya = async (method: 'GET' | 'POST', call: string, params: Record<string, string | number>) : Promise<Json> => {
            const query = Object.entries(params).map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`).join('&');
            const cookieHeader = cookieHeaderOf(cookies);
            const response = await this.#host.fetch(`${brand.loginUrl}/${call}?${query}`, { method, headers: { 'User-Agent': USER_AGENT, ...(cookieHeader ? { Cookie: cookieHeader } : {}) }, timeoutMs: REQUEST_TIMEOUT_MS });
            Object.assign(cookies, cookiesOf(response.headers['set-cookie']));
            const answer = await jsonOf(response);
            if (!response.ok || !isRecord(answer)) {
                throw new UconnectError(`The login failed (${call}: HTTP ${response.status}).`);
            }
            if (answer.statusCode !== 200 || (numberOf(answer.errorCode) ?? 0) !== 0) {
                // 403042: a wrong login or password.
                throw new UconnectError(answer.errorCode === 403042 ? 'The login or password is wrong.' : `The login failed: ${String(answer.errorMessage ?? answer.errorCode)}${optionalString(answer.errorDetails) ? ` (${optionalString(answer.errorDetails)})` : ''}.`);
            }
            return answer;
        };

        await gigya('GET', 'accounts.webSdkBootstrap', { apiKey: brand.loginKey });
        const login = await gigya('POST', 'accounts.login', { ...GIGYA_PARAMS, APIKey: brand.loginKey, loginID: this.#email, password: this.#password, sessionExpiration: 300, include: 'profile,data,emails,subscriptions,preferences' });
        const uid = optionalString(login.UID);
        const loginToken = optionalString(at(login, 'sessionInfo', 'login_token'));
        if (!uid || !loginToken) {
            throw new UconnectError('The login gave no account.');
        }
        const jwt = optionalString((await gigya('POST', 'accounts.getJWT', { ...GIGYA_PARAMS, APIKey: brand.loginKey, login_token: loginToken, fields: JWT_FIELDS })).id_token);
        if (!jwt) {
            throw new UconnectError('The login gave no token.');
        }

        const exchange = await this.#host.fetch(brand.tokenUrl, { method: 'POST', headers: this.#apiHeaders(brand.api.key), body: JSON.stringify({ gigya_token: jwt }), timeoutMs: REQUEST_TIMEOUT_MS });
        const identity = await jsonOf(exchange);
        const token = optionalString(at(identity, 'Token'));
        const identityId = optionalString(at(identity, 'IdentityId'));
        if (!exchange.ok || !token || !identityId) {
            throw new UconnectError(`The car's cloud refused the login (HTTP ${exchange.status}).`);
        }

        const cognito = await this.#host.fetch(`https://cognito-identity.${brand.region}.amazonaws.com/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityService.GetCredentialsForIdentity' },
            body: JSON.stringify({ IdentityId: identityId, Logins: { 'cognito-identity.amazonaws.com': token } }),
            timeoutMs: REQUEST_TIMEOUT_MS,
        });
        const credentials = at(await jsonOf(cognito), 'Credentials');
        const accessKeyId = optionalString(at(credentials, 'AccessKeyId'));
        const secretAccessKey = optionalString(at(credentials, 'SecretKey'));
        const expiration = numberOf(at(credentials, 'Expiration'));
        if (!cognito.ok || !accessKeyId || !secretAccessKey || expiration === undefined) {
            throw new UconnectError(`The car's cloud gave no credentials (HTTP ${cognito.status}).`);
        }

        this.#session = { uid, aws: { accessKeyId, secretAccessKey, sessionToken: optionalString(at(credentials, 'SessionToken')) }, expires: expiration * 1000 };
        return this.#session;
    }

    /** A PIN token for commands, kept until it expires (UC-2). */
    async #pinAuth(sdp: string) : Promise<string> {
        if (this.#pinToken && this.#now() < this.#pinToken.expires - 30_000) {
            return this.#pinToken.token;
        }
        if (this.#pinLocked) {
            throw new UconnectError('The PIN is locked: unlock it in the brand\'s app, then restart the app.');
        }
        if (this.#pinRefused) {
            throw new UconnectError(PIN_REFUSED);
        }
        if (!this.#pin) {
            throw new UconnectError('Commands need the Uconnect PIN in the connection.');
        }
        const session = await this.#login();
        const response = await this.#signedFetch('POST', `${this.#brand.mfa.url}/v1/accounts/${session.uid}/${encodeURIComponent(sdp)}/pin/authenticate/`, this.#brand.mfa.key, { pin: bytesToBase64(utf8Encode(this.#pin)) });
        if (response.status === 423) {
            this.#pinLocked = true;
            throw new UconnectError('The PIN is locked: unlock it in the brand\'s app, then restart the app.');
        }
        const answer = await jsonOf(response);
        const token = optionalString(at(answer, 'token'));
        if (response.status === 400 || response.status === 401 || response.status === 403) {
            this.#pinRefused = true;
            throw new UconnectError(PIN_REFUSED);
        }
        if (!response.ok || !token) {
            throw new UconnectError(`The PIN was not taken (HTTP ${response.status}).`);
        }
        this.#pinToken = { token, expires: this.#now() + (numberOf(at(answer, 'expiry')) ?? 60_000) };

        return token;
    }

    async #api(method: 'GET' | 'POST', path: string, body?: Json) : Promise<unknown> {
        const response = await this.#signedFetch(method, `${this.#brand.api.url}${path}`, this.#brand.api.key, body);
        if (response.status === 401 || response.status === 403) {
            // Credentials taken back early: log in again at the next call.
            this.#session = undefined;
            throw new UconnectError(`The car's cloud refused the request (HTTP ${response.status}); it logs in again at the next refresh.`);
        }
        if (!response.ok) {
            throw new UconnectError(`The car's cloud answered HTTP ${response.status}.`);
        }

        return jsonOf(response);
    }

    async #signedFetch(method: 'GET' | 'POST', url: string, apiKey: string, body?: Json) : Promise<HostResponse> {
        const session = await this.#login();
        const text = body === undefined ? '' : JSON.stringify(body);
        const headers = this.#apiHeaders(apiKey);
        const signature = signAws(method, url, headers, text, session.aws, this.#brand.region, 'execute-api', this.#now());

        return this.#host.fetch(url, { method, headers: { ...headers, ...signature }, ...(body === undefined ? {} : { body: text }), timeoutMs: REQUEST_TIMEOUT_MS });
    }

    /** The headers the API gateways want: the web portal's (py-uconnect's `api_headers`). */
    #apiHeaders(apiKey: string) : Record<string, string> {
        return {
            'User-Agent': USER_AGENT,
            'Content-Type': 'application/json',
            'x-clientapp-name': 'CWP',
            'x-clientapp-version': '1.0',
            'x-originator-type': 'web',
            'clientrequestid': Math.random().toString(16).slice(2, 10).toUpperCase() + Math.random().toString(16).slice(2, 10).toUpperCase(),
            'x-api-key': apiKey,
            'locale': this.#brand.locale,
        };
    }
}

async function jsonOf(response: HostResponse) : Promise<unknown> {
    try {
        return JSON.parse(await response.text());
    } catch {
        return undefined;
    }
}

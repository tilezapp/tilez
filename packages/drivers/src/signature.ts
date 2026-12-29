import { sha256, toHex } from '@tilez/util';
import { driverSecretKeys, isBuiltInDriverName } from './config.ts';

// A data source's signature (docs/specs/data-logging.md DL-2): what a value is, whoever reads it. The
// driver, the connection's configuration without what does not say which system it is (its
// credentials, how often it is read), and the source's options without the id and interval a
// dashboard gives them. Two connections with the same signature read the same system, whatever they
// are called, so the hub's logger reads it once, and a dashboard on any device finds a value's
// history on the hub. The app and the hub both work it out here, so they agree.

/**
 * Config fields that say how a system is read, not which one it is; `topics`: what an MQTT connection's
 * list offers (mqtt-driver.md MQ-11); `get`, `post`, `put`: what an HTTP API's tiles may send
 * (http-api-driver.md HA-4).
 */
const NOT_OF_THE_SYSTEM = new Set(['refreshInterval', 'topics', 'get', 'post', 'put']);
/**
 * What a dashboard adds to a source's options, and what asks for a value's past rather than for
 * another value: the demo driver's `history` (demo-driver.md DM-18), for a trend or a graph. For MQTT,
 * where and what a source sends, and when its value is old (`setTopic`, `message`, `staleAfter`;
 * mqtt-driver.md MQ-11).
 */
const NOT_OF_THE_SOURCE = new Set(['id', 'refreshInterval', 'history', 'setTopic', 'message', 'staleAfter']);

/** A source's options for its value now, as the hub logs it: without a `history`, which asks for its past (DM-18). */
export function valueNowOptions(options: Readonly<Record<string, unknown>>) : Record<string, unknown> {
    return Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'history'));
}

/** JSON with every object's keys sorted, without undefined values: the same for the same data. */
function canonical(value: unknown) : string {
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonical(item ?? null)).join(',')}]`;
    }

    if (typeof value === 'object' && value !== null) {
        const entries = Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .sort(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0));

        return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
    }

    return JSON.stringify(value);
}

function without(record: Readonly<Record<string, unknown>>, left: ReadonlySet<string>) : Record<string, unknown> {
    return Object.fromEntries(Object.entries(record).filter(([key]) => !left.has(key)));
}

/** The text a signature is the hash of; undefined for a driver that is not built in (DL-11). */
export function signatureText(driver: string, config: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>) : string | undefined {
    if (!isBuiltInDriverName(driver)) {
        return undefined;
    }

    const notOfTheSystem = new Set([...NOT_OF_THE_SYSTEM, ...driverSecretKeys(driver)]);

    return canonical({ driver, config: without(config, notOfTheSystem), options: without(options, NOT_OF_THE_SOURCE) });
}

/**
 * The signature of a source: 16 hex digits of the SHA-256 of `signatureText`, so that it can travel
 * and be kept without the connection's address in it. Undefined for a driver that is not built in.
 */
export function signatureOf(driver: string, config: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>) : string | undefined {
    const text = signatureText(driver, config, options);

    return text === undefined ? undefined : toHex(sha256(text)).slice(0, 16);
}

/** The signature of a connection, its sources aside: which system it reads. */
export function connectionSignatureOf(driver: string, config: Readonly<Record<string, unknown>>) : string | undefined {
    return signatureOf(driver, config, {});
}

import type { SeriesTags } from './history.ts';

// Logged values written to InfluxDB (docs/specs/data-logging.md DL-19, DL-20): each InfluxDB the
// admin sets up gets every value the hub's history keeps, in the history's own format (the owner,
// 2026-11-14): the measurement `tilez`, the field `value`, the value's tags, in milliseconds. Values
// wait in memory and go with the history's minute; while an InfluxDB does not answer they wait, up to
// a day and 100 000 of them, the oldest dropped first, and the admin page says how far behind it is.
// The hub reaches an InfluxDB directly, not through the bridge's network policy: it is the admin's
// own setting, and may well run on the hub's machine.

export const INFLUX_MEASUREMENT = 'tilez';
const DAY_MS = 86_400_000;
/** The most values waiting for one InfluxDB: about 10 MB. */
const MAX_WAITING = 100_000;
/** Lines sent in one request. */
const BATCH = 5000;
const TIMEOUT_MS = 15_000;

/** An InfluxDB the hub writes to (DL-19). */
export interface InfluxTarget {
    /** Its name on the admin page, as a connection's. */
    id: string;
    version: 1 | 2;
    /** `http://192.168.1.20:8086` */
    url: string;
    /** InfluxDB 1: the database, and a user and password where it asks for them. */
    database?: string;
    username?: string;
    password?: string;
    /** InfluxDB 2: the organization, the bucket and an API token. */
    org?: string;
    bucket?: string;
    token?: string;
    /** Turned off: nothing is written, nothing waits. */
    off?: true;
}

/** A point the history kept, as it goes to InfluxDB. */
export interface InfluxPoint {
    tags: SeriesTags;
    value: number;
    /** Milliseconds. */
    ts: number;
}

/** How writing to one InfluxDB is doing, for the admin page (DL-20). */
export interface InfluxStatus {
    waiting: number;
    /** The oldest value waiting, when one is. */
    oldest?: number;
    lastWritten?: number;
    error?: string;
    /** Values dropped since the hub started: older than a day, or too many waiting. */
    dropped: number;
}

/** Why a target cannot be one, or undefined when it can. */
export function influxTargetProblem(target: InfluxTarget) : string | undefined {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(target.id)) {
        return 'A name of letters, digits, "-" and "_", at most 64.';
    }

    if (!/^https?:\/\/[^\s/]+/i.test(target.url)) {
        return 'Its address is an http or https address, such as http://192.168.1.20:8086.';
    }

    if (target.version === 1) {
        return target.database ? undefined : 'InfluxDB 1 needs its database.';
    }

    if (target.version === 2) {
        return target.org && target.bucket && target.token ? undefined : 'InfluxDB 2 needs its organization, bucket and API token.';
    }

    return 'Its version is 1 or 2.';
}

/** Escapes a tag key or value, or the measurement: commas, spaces and `=`; a line break is not allowed, so it becomes a space. */
const escapeTag = (text: string) : string => text.replace(/[\r\n]+/g, ' ').replace(/[,= ]/g, (character) => `\\${character}`);

/** A point in InfluxDB's line protocol, its time in milliseconds. */
export function lineOf(point: InfluxPoint) : string {
    const tags = Object.keys(point.tags)
        .sort()
        .filter((key) => point.tags[key] !== '')
        .map((key) => `,${escapeTag(key)}=${escapeTag(point.tags[key]!)}`)
        .join('');

    return `${escapeTag(INFLUX_MEASUREMENT)}${tags} value=${point.value} ${Math.round(point.ts)}`;
}

const base = (target: InfluxTarget) : string => target.url.replace(/\/+$/, '');

function authorization(target: InfluxTarget) : Record<string, string> {
    if (target.version === 2) {
        return { authorization: `Token ${target.token ?? ''}` };
    }

    return target.username ? { authorization: `Basic ${Buffer.from(`${target.username}:${target.password ?? ''}`).toString('base64')}` } : {};
}

/** The request that writes lines to a target. */
export function writeRequest(target: InfluxTarget) : { url: string; headers: Record<string, string> } {
    const url = target.version === 2
        ? `${base(target)}/api/v2/write?org=${encodeURIComponent(target.org ?? '')}&bucket=${encodeURIComponent(target.bucket ?? '')}&precision=ms`
        : `${base(target)}/write?db=${encodeURIComponent(target.database ?? '')}&precision=ms`;

    return { url, headers: { 'content-type': 'text/plain; charset=utf-8', ...authorization(target) } };
}

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** Why InfluxDB refused, from its answer. */
async function refusal(response: Response) : Promise<string> {
    let said = '';

    try {
        const body = (await response.json()) as { error?: unknown; message?: unknown };
        said = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : '';
    } catch {
        // Not JSON: the status alone.
    }

    return said === '' ? `InfluxDB answered ${response.status}` : `InfluxDB answered ${response.status}: ${said}`;
}

/** Whether the target answers and takes its credentials, without writing anything (the admin page's test). */
export async function testInflux(target: InfluxTarget, fetcher: typeof fetch = fetch) : Promise<{ ok: true; detail: string } | { ok: false; reason: string }> {
    const problem = influxTargetProblem(target);

    if (problem) {
        return { ok: false, reason: problem };
    }

    try {
        if (target.version === 2) {
            const response = await fetcher(`${base(target)}/api/v2/buckets?org=${encodeURIComponent(target.org ?? '')}&name=${encodeURIComponent(target.bucket ?? '')}`, { headers: authorization(target), signal: AbortSignal.timeout(TIMEOUT_MS) });

            if (!response.ok) {
                return { ok: false, reason: await refusal(response) };
            }

            const body = (await response.json()) as { buckets?: unknown[] };

            return Array.isArray(body.buckets) && body.buckets.length > 0 ? { ok: true, detail: `InfluxDB 2 answers, with the bucket "${target.bucket}".` } : { ok: false, reason: `InfluxDB 2 answers, but the organization "${target.org}" has no bucket "${target.bucket}".` };
        }

        const response = await fetcher(`${base(target)}/query?db=${encodeURIComponent(target.database ?? '')}&q=${encodeURIComponent('SHOW MEASUREMENTS LIMIT 1')}`, { headers: authorization(target), signal: AbortSignal.timeout(TIMEOUT_MS) });

        if (!response.ok) {
            return { ok: false, reason: await refusal(response) };
        }

        const body = (await response.json()) as { results?: { error?: unknown }[] };
        const error = body.results?.[0]?.error;

        return typeof error === 'string' ? { ok: false, reason: `InfluxDB answered: ${error}` } : { ok: true, detail: `InfluxDB 1 answers, with the database "${target.database}".` };
    } catch (error) {
        return { ok: false, reason: messageOf(error) };
    }
}

export interface InfluxSink {
    /** The InfluxDBs to write to now: a new one starts empty, one removed or turned off is forgotten. */
    setTargets(targets: readonly InfluxTarget[]) : void;
    /** Points the history kept, for every InfluxDB that is on. */
    add(points: readonly InfluxPoint[]) : void;
    /** Sends what waits, a batch at a time, to each InfluxDB in turn. */
    send() : Promise<void>;
    status() : Record<string, InfluxStatus>;
}

interface Queue {
    target: InfluxTarget;
    lines: { line: string; ts: number }[];
    lastWritten?: number;
    error?: string;
    dropped: number;
}

export function createInfluxSink({ fetch: fetcher = fetch, now = () => Date.now(), log = () => undefined }: { fetch?: typeof fetch; now?: () => number; log?: (message: string) => void } = {}) : InfluxSink {
    const queues = new Map<string, Queue>();
    let sending: Promise<void> | undefined;

    /** Drops what is older than a day, and the oldest beyond the most that may wait. */
    function trim(queue: Queue) : void {
        const before = queue.lines.length;
        const fresh = queue.lines.filter((entry) => entry.ts >= now() - DAY_MS);

        queue.lines = fresh.length > MAX_WAITING ? fresh.slice(fresh.length - MAX_WAITING) : fresh;
        queue.dropped += before - queue.lines.length;
    }

    async function sendTo(queue: Queue) : Promise<void> {
        trim(queue);

        while (queue.lines.length > 0) {
            const batch = queue.lines.slice(0, BATCH);
            const { url, headers } = writeRequest(queue.target);

            try {
                const response = await fetcher(url, { method: 'POST', headers, body: batch.map((entry) => entry.line).join('\n'), signal: AbortSignal.timeout(TIMEOUT_MS) });

                if (!response.ok) {
                    throw new Error(await refusal(response));
                }
            } catch (error) {
                const reason = messageOf(error);

                if (queue.error !== reason) {
                    log(`logging: InfluxDB "${queue.target.id}": ${reason}; ${queue.lines.length} values wait`);
                }

                queue.error = reason;

                return;
            }

            queue.lines.splice(0, batch.length);
            queue.lastWritten = now();

            if (queue.error !== undefined) {
                log(`logging: InfluxDB "${queue.target.id}" takes values again`);
                delete queue.error;
            }
        }
    }

    return {
        setTargets(targets) {
            const on = targets.filter((target) => !target.off);

            for (const id of queues.keys()) {
                if (!on.some((target) => target.id === id)) {
                    queues.delete(id);
                }
            }

            for (const target of on) {
                const queue = queues.get(target.id);

                if (queue) {
                    queue.target = target;
                } else {
                    queues.set(target.id, { target, lines: [], dropped: 0 });
                }
            }
        },

        add(points) {
            if (points.length === 0) {
                return;
            }

            const lines = points.map((point) => ({ line: lineOf(point), ts: point.ts }));

            for (const queue of queues.values()) {
                queue.lines.push(...lines);

                if (queue.lines.length > MAX_WAITING) {
                    trim(queue);
                }
            }
        },

        send() {
            // One round at a time: a slow InfluxDB does not pile requests up.
            sending ??= (async () => {
                for (const queue of [...queues.values()]) {
                    await sendTo(queue);
                }
            })().finally(() => {
                sending = undefined;
            });

            return sending;
        },

        status() {
            return Object.fromEntries([...queues].map(([id, queue]) => [id, {
                waiting: queue.lines.length,
                ...(queue.lines[0] ? { oldest: queue.lines[0].ts } : {}),
                ...(queue.lastWritten !== undefined ? { lastWritten: queue.lastWritten } : {}),
                ...(queue.error !== undefined ? { error: queue.error } : {}),
                dropped: queue.dropped,
            }]));
        },
    };
}

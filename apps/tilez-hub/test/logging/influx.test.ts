import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInfluxSink, influxTargetProblem, lineOf, testInflux, writeRequest, type InfluxTarget } from '../../src/logging/influx.ts';

// Logged values written to InfluxDB (data-logging DL-19, DL-20), against a stand-in InfluxDB that
// answers InfluxDB 1's and 2's writes and the test's questions, with made-up credentials.

const T0 = Date.parse('2026-11-14T10:00:00Z');
const DAY = 86_400_000;
const TAGS = { connection: 'evcc', part: 'loadpoints/@db:34', attribute: 'chargePower' };

interface Received {
    method: string;
    url: string;
    authorization: string | undefined;
    body: string;
}

/** A stand-in InfluxDB: it records what it is sent, and fails while `down`. */
function standIn() {
    const received: Received[] = [];
    const state = { down: false };
    const server = http.createServer((request, response) => {
        let body = '';

        request.on('data', (chunk: Buffer) => {
            body += chunk.toString('utf8');
        });
        request.on('end', () => {
            received.push({ method: request.method ?? '', url: request.url ?? '', authorization: request.headers.authorization, body });

            if (state.down) {
                response.writeHead(503).end(JSON.stringify({ error: 'starting up' }));
            } else if (request.url?.startsWith('/query')) {
                response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ results: [request.url.includes('db=home') ? {} : { error: 'database not found: other' }] }));
            } else if (request.url?.startsWith('/api/v2/buckets')) {
                response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ buckets: request.url.includes('name=tilez') ? [{ name: 'tilez' }] : [] }));
            } else {
                response.writeHead(204).end();
            }
        });
    });

    return { server, received, state };
}

describe('InfluxDB (data-logging DL-19, DL-20)', () => {
    let influx: ReturnType<typeof standIn>;
    let url: string;
    let now: number;

    beforeEach(async () => {
        influx = standIn();
        await new Promise<void>((resolve) => influx.server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${(influx.server.address() as AddressInfo).port}`;
        now = T0;
    });

    afterEach(async () => {
        await new Promise((resolve) => influx.server.close(resolve));
    });

    const v1 = () : InfluxTarget => ({ id: 'home', version: 1, url, database: 'home', username: 'tilez', password: 'made-up' });
    const v2 = () : InfluxTarget => ({ id: 'cloud', version: 2, url: `${url}/`, org: 'casa', bucket: 'tilez', token: 'made-up-token' });

    it('writes a point as the history keeps it: one measurement, its tags escaped, in milliseconds', () => {
        expect(lineOf({ tags: TAGS, value: 7360, ts: T0 })).toBe(`tilez,attribute=chargePower,connection=evcc,part=loadpoints/@db:34 value=7360 ${T0}`);
        expect(lineOf({ tags: { connection: 'My hub', room: 'a,b=c' }, value: 21.5, ts: T0 })).toBe(`tilez,connection=My\\ hub,room=a\\,b\\=c value=21.5 ${T0}`);
        expect(writeRequest(v2()).url).toBe(`${url}/api/v2/write?org=casa&bucket=tilez&precision=ms`);
    });

    it('sends what the history kept to each InfluxDB, version 1 and 2, with their credentials', async () => {
        const sink = createInfluxSink({ now: () => now });

        sink.setTargets([v1(), v2(), { ...v1(), id: 'off', off: true }]);
        sink.add([{ tags: TAGS, value: 7360, ts: T0 }, { tags: TAGS, value: 7400, ts: T0 + 10_000 }]);
        await sink.send();

        expect(influx.received.map((each) => [each.method, each.url, each.authorization?.split(' ')[0], each.body.split('\n').length])).toEqual([
            ['POST', '/write?db=home&precision=ms', 'Basic', 2],
            ['POST', '/api/v2/write?org=casa&bucket=tilez&precision=ms', 'Token', 2],
        ]);
        expect(influx.received[1]?.authorization).toBe('Token made-up-token');
        expect(sink.status()).toEqual({ home: { waiting: 0, lastWritten: T0, dropped: 0 }, cloud: { waiting: 0, lastWritten: T0, dropped: 0 } });
    });

    it('keeps values while InfluxDB does not answer, sends them when it does, and drops those older than a day', async () => {
        const sink = createInfluxSink({ now: () => now });

        sink.setTargets([v1()]);
        influx.state.down = true;
        sink.add([{ tags: TAGS, value: 1, ts: T0 }]);
        await sink.send();
        expect(sink.status().home).toEqual({ waiting: 1, oldest: T0, error: 'InfluxDB answered 503: starting up', dropped: 0 });

        now = T0 + DAY + 60_000;
        sink.add([{ tags: TAGS, value: 2, ts: now }]);
        influx.state.down = false;
        await sink.send();

        expect(influx.received.at(-1)?.body).toBe(`tilez,attribute=chargePower,connection=evcc,part=loadpoints/@db:34 value=2 ${now}`);
        expect(sink.status().home).toEqual({ waiting: 0, lastWritten: now, dropped: 1 });
    });

    it('tests an InfluxDB without writing to it', async () => {
        expect(await testInflux(v1())).toEqual({ ok: true, detail: 'InfluxDB 1 answers, with the database "home".' });
        expect(await testInflux({ ...v1(), database: 'other' })).toEqual({ ok: false, reason: 'InfluxDB answered: database not found: other' });
        expect(await testInflux(v2())).toEqual({ ok: true, detail: 'InfluxDB 2 answers, with the bucket "tilez".' });
        expect(await testInflux({ ...v2(), bucket: 'nope' })).toEqual({ ok: false, reason: 'InfluxDB 2 answers, but the organization "casa" has no bucket "nope".' });
        expect(influx.received.every((each) => each.method === 'GET')).toBe(true);
        expect(influxTargetProblem({ id: 'x', version: 2, url, org: 'casa' })).toBe('InfluxDB 2 needs its organization, bucket and API token.');
    });
});

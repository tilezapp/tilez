import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockBridge, type Bridge, type HttpRequest } from '@tilez/bridge';
import { SERVER_PATH } from '../../src/data/casa_server.ts';
import type { HubWord } from '../../src/bridge/server_transport.ts';
import { REPORT_EVERY_MS, hubPresenceSender, startPresenceReporter, wordOfAnswer, type PresenceReport } from '../../src/data/hub_presence.ts';

// An app tells its hub what it shows, and that it is in front (hub-usability.md HB-18).

function fakeTimers() {
    const running = new Map<number, { callback: () => void; ms: number }>();
    let next = 1;

    return {
        timers: {
            setInterval: (callback: () => void, ms: number) : unknown => {
                running.set(next, { callback, ms });

                return next++;
            },
            clearInterval: (timer: unknown) : void => {
                running.delete(timer as number);
            },
        },
        tick: () : void => {
            for (const { callback } of [...running.values()]) {
                callback();
            }
        },
        running,
    };
}

const settle = () : Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('the presence reporter', () => {
    it('tells the hub at once, when the dashboard changes, and every minute', () => {
        const sent: PresenceReport[] = [];
        const { timers, tick, running } = fakeTimers();
        const reporter = startPresenceReporter(async (report) => void sent.push(report), timers);

        expect(sent).toEqual([{ dashboard: undefined }]);
        expect([...running.values()].map((timer) => timer.ms)).toEqual([REPORT_EVERY_MS]);

        reporter.show({ dashboard: 'Kitchen' });
        reporter.show({ dashboard: 'Kitchen' });
        tick();

        expect(sent).toEqual([{ dashboard: undefined }, { dashboard: 'Kitchen' }, { dashboard: 'Kitchen' }]);
    });

    it('says it went away in the background, and tells again in front', () => {
        const sent: PresenceReport[] = [];
        const { timers, tick, running } = fakeTimers();
        const reporter = startPresenceReporter(async (report) => void sent.push(report), timers);

        reporter.show({ dashboard: 'Hall' });
        sent.length = 0;
        reporter.setForeground(false);
        tick();

        expect(sent).toEqual([{ away: true }]);
        expect(running.size).toBe(0);

        reporter.show({ dashboard: 'Kitchen' });
        reporter.setForeground(true);

        expect(sent).toEqual([{ away: true }, { dashboard: 'Kitchen' }]);
        expect(running.size).toBe(1);
    });

    it('tells nothing once stopped, and lets a failed report go', async () => {
        const sent: PresenceReport[] = [];
        const { timers, running } = fakeTimers();
        const reporter = startPresenceReporter(async (report) => {
            sent.push(report);
            throw new Error('the hub is away');
        }, timers);

        await settle();
        reporter.stop();
        reporter.show({ dashboard: 'Kitchen' });
        reporter.setForeground(false);

        expect(sent).toHaveLength(1);
        expect(running.size).toBe(0);
    });
});

describe('telling the hub', () => {
    beforeEach(() => {
        // A native shell announces itself; without it the app takes itself for a page of the hub.
        (globalThis as { casaHost?: unknown }).casaHost = { platform: 'test' };
    });

    afterEach(() => {
        delete (globalThis as { casaHost?: unknown }).casaHost;
    });

    function hubSaying(offers: string[]) : { bridge: Bridge; requests: HttpRequest[] } {
        const requests: HttpRequest[] = [];
        const bridge = createMockBridge({
            http: async (request) => {
                requests.push(request);
                const body = request.url.endsWith('/api/server') ? { kind: 'tilez-hub', version: '1.0.6', offers, signIn: ['code'] } : { id: 'a1', name: 'Kitchen', version: 'v2' };

                return { status: 200, body: new TextEncoder().encode(JSON.stringify(body)), headers: {} };
            },
        });

        return { bridge, requests };
    }

    const join = async (bridge: Bridge) : Promise<void> => {
        await bridge.storage.write(SERVER_PATH, new TextEncoder().encode(JSON.stringify({ url: 'http://pi.local:8080', token: 't'.repeat(43) })));
    };

    it('sends nothing from an app that joined no hub', async () => {
        const { bridge, requests } = hubSaying(['presence']);

        await hubPresenceSender(bridge)({ dashboard: 'Kitchen' });

        expect(requests).toEqual([]);
    });

    it('tells a hub that listens, asking once whether it does', async () => {
        const { bridge, requests } = hubSaying(['dashboards', 'presence']);
        const send = hubPresenceSender(bridge);

        await join(bridge);
        await send({ dashboard: 'Kitchen' });
        await send({ away: true });

        expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
            'GET http://pi.local:8080/api/server',
            'PUT http://pi.local:8080/api/presence',
            'PUT http://pi.local:8080/api/presence',
        ]);
        expect(requests[1]!.headers?.authorization).toBe(`Bearer ${'t'.repeat(43)}`);
        expect(new TextDecoder().decode(requests[1]!.body as Uint8Array)).toBe('{"dashboard":"Kitchen"}');
        expect(new TextDecoder().decode(requests[2]!.body as Uint8Array)).toBe('{"away":true}');
    });

    it('passes on what the hub answers it has of the dashboard shown (HB-4)', async () => {
        const { bridge, requests } = hubSaying(['presence']);
        const heard: HubWord[] = [];
        const send = hubPresenceSender(bridge, (word) => heard.push(word));

        await join(bridge);
        await send({ dashboard: 'Kitchen', id: 'a1' });
        await send({ away: true });

        expect(heard).toEqual([{ type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' }]);
        expect(new TextDecoder().decode(requests[1]!.body as Uint8Array)).toBe('{"dashboard":"Kitchen","id":"a1"}');
    });

    it('turns the hub\'s answer into the word a page hears (HB-6, HB-7)', () => {
        const shown = { dashboard: 'Kitchen', id: 'a1' };

        expect(wordOfAnswer(shown, { id: 'a1', name: 'Kitchen', version: 'v2' })).toEqual({ type: 'changed', dashboard: 'Kitchen', version: 'v2', id: 'a1' });
        expect(wordOfAnswer(shown, { id: 'a1', name: 'Hall', version: 'v2' })).toEqual({ type: 'renamed', dashboard: 'Hall', from: 'Kitchen', id: 'a1' });
        expect(wordOfAnswer(shown, { gone: true })).toEqual({ type: 'deleted', dashboard: 'Kitchen', id: 'a1' });
        expect(wordOfAnswer(shown, {})).toBeUndefined();
    });

    it('tells an older hub nothing', async () => {
        const { bridge, requests } = hubSaying(['dashboards', 'bridge']);
        const send = hubPresenceSender(bridge);

        await join(bridge);
        await send({ dashboard: 'Kitchen' });
        await send({ dashboard: 'Kitchen' });

        expect(requests.map((request) => request.url)).toEqual(['http://pi.local:8080/api/server']);
    });
});

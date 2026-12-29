import { describe, expect, it } from 'vitest';
import { FrameType, decodeFrame, encodeFrame } from '@tilez/bridge';
import { NOT_PAIRED_CLOSE_CODE, RECONNECT_MIN_MS, hubWordOf, serverTransport, type BrowserPage, type HubWord } from '../../src/bridge/server_transport.ts';

class FakeSocket {
    static all: FakeSocket[] = [];
    binaryType = '';
    readyState = 0;
    sent: (Uint8Array | string)[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    isClosed = false;

    constructor(readonly url: string) {
        FakeSocket.all.push(this);
    }

    send(data: Uint8Array | string) : void {
        this.sent.push(data);
    }

    close() : void {
        this.isClosed = true;
    }

    open() : void {
        this.readyState = 1;
        this.onopen?.();
    }

    drop(code: number) : void {
        this.readyState = 3;
        this.onclose?.({ code });
    }
}

function fakePage(protocol = 'https:', paired: boolean | 'unreachable' = true, offers?: string[]) {
    FakeSocket.all = [];
    const timers: { callback: () => void; ms: number }[] = [];
    const visited: string[] = [];
    let onVisibility: () => void = () => {};
    const onPage: Record<string, (event: { persisted?: boolean }) => void> = {};
    const page: BrowserPage & { document: { visibilityState: string } } = {
        WebSocket: FakeSocket,
        location: { protocol, host: 'casa.lan:8443', assign: (url) => visited.push(url) },
        document: {
            visibilityState: 'visible',
            addEventListener: (_type, listener) => {
                onVisibility = listener;
            },
        },
        fetch: async (url) => {
            if (paired === 'unreachable') {
                throw new Error('offline');
            }

            return { ok: true, json: async () => (url === '/api/server' ? (offers ? { kind: 'tilez-cloud', offers } : {}) : { paired }) };
        },
        setTimeout: (callback, ms) => timers.push({ callback, ms }),
        clearTimeout: () => {},
        addEventListener: (type, listener) => {
            onPage[type] = listener;
        },
    };

    return {
        page,
        timers,
        visited,
        visibility: () => onVisibility(),
        pageHide: () => onPage.pagehide?.({ persisted: true }),
        pageShow: () => onPage.pageshow?.({ persisted: true }),
    };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const frame = (channelId: number) => encodeFrame({ type: FrameType.Request, channelId, payload: new Uint8Array([1]) });

describe('server transport', () => {
    it('is for pages served over HTTP(S) only', () => {
        expect(serverTransport(fakePage('file:').page)).toBeNull();
        expect(serverTransport(fakePage('https:').page)).not.toBeNull();
        expect(FakeSocket.all[0]?.url).toBe('wss://casa.lan:8443/bridge');
    });

    it('sends what was posted before the socket opened, once it opens', () => {
        const { page } = fakePage();
        const transport = serverTransport(page)!;
        transport.post(frame(1));
        const socket = FakeSocket.all[0]!;
        expect(socket.sent).toHaveLength(0);

        socket.open();
        transport.post(frame(2));
        expect(socket.sent.map((bytes) => decodeFrame(bytes as Uint8Array).channelId)).toEqual([1, 2]);
    });

    it('reports a lost connection and connects again with back-off', async () => {
        const { page, timers } = fakePage();
        const transport = serverTransport(page)!;
        const resets: string[] = [];
        transport.onReset!((reason) => resets.push(reason));
        FakeSocket.all[0]!.open();

        FakeSocket.all[0]!.drop(1006);
        await settle();
        expect(resets).toEqual(['connection closed (1006)']);
        expect(timers.map((timer) => timer.ms)).toEqual([RECONNECT_MIN_MS]);

        // A frame while waiting goes with the next connection.
        transport.post(frame(3));
        expect(FakeSocket.all).toHaveLength(1);
        timers[0]!.callback();
        FakeSocket.all[1]!.open();
        expect(FakeSocket.all[1]!.sent.map((bytes) => decodeFrame(bytes as Uint8Array).channelId)).toEqual([3]);

        FakeSocket.all[1]!.drop(1006);
        await settle();
        timers[1]!.callback();
        FakeSocket.all[2]!.drop(1006);
        await settle();
        expect(timers.map((timer) => timer.ms)).toEqual([RECONNECT_MIN_MS, RECONNECT_MIN_MS, RECONNECT_MIN_MS * 2]);
    });

    it('goes to the pairing page when the server no longer knows the browser', async () => {
        const closed = fakePage();
        serverTransport(closed.page);
        FakeSocket.all[0]!.drop(NOT_PAIRED_CLOSE_CODE);
        expect(closed.visited).toEqual(['/pair']);

        const refused = fakePage('https:', false);
        serverTransport(refused.page);
        FakeSocket.all[0]!.drop(1006);
        await settle();
        expect(refused.visited).toEqual(['/pair']);
        expect(refused.timers).toHaveLength(0);

        const offline = fakePage('https:', 'unreachable');
        serverTransport(offline.page);
        FakeSocket.all[0]!.drop(1006);
        await settle();
        expect(offline.visited).toEqual([]);
        expect(offline.timers).toHaveLength(1);
    });

    it('leaves a server without a bridge alone: no pairing page, no reconnecting (tilez-cloud)', async () => {
        const cloud = fakePage('https:', false, ['dashboards', 'admin']);
        serverTransport(cloud.page);
        FakeSocket.all[0]!.drop(1006);
        await settle();
        expect(cloud.visited).toEqual([]);
        expect(cloud.timers).toHaveLength(0);

        const node = fakePage('https:', false, ['dashboards', 'bridge']);
        serverTransport(node.page);
        FakeSocket.all[0]!.drop(1006);
        await settle();
        expect(node.visited).toEqual(['/pair']);
    });

    it('tells the hub which of its dashboards the page shows, and again after connecting again (hub-usability.md HB-18)', async () => {
        const { page, timers } = fakePage();
        const transport = serverTransport(page)!;

        // Before the connection opens, it waits for it.
        transport.tellShowing('Kitchen');
        expect(FakeSocket.all[0]!.sent).toEqual([]);

        FakeSocket.all[0]!.open();
        expect(FakeSocket.all[0]!.sent).toEqual(['{"type":"showing","dashboard":"Kitchen"}']);

        transport.tellShowing(undefined);
        expect(FakeSocket.all[0]!.sent.at(-1)).toBe('{"type":"showing"}');

        transport.tellShowing('Hall');
        FakeSocket.all[0]!.drop(1006);
        await settle();
        timers[0]!.callback();
        FakeSocket.all[1]!.open();
        expect(FakeSocket.all[1]!.sent).toEqual(['{"type":"showing","dashboard":"Hall"}']);
    });

    it('closes its connection when the page is left or kept in the back/forward cache, and connects again when it comes back', () => {
        const { page, timers, pageHide, pageShow } = fakePage();
        const transport = serverTransport(page)!;
        const resets: string[] = [];
        transport.onReset!((reason) => resets.push(reason));
        FakeSocket.all[0]!.open();
        transport.tellShowing('Kitchen');

        pageHide();
        expect(FakeSocket.all[0]!.isClosed).toBe(true);
        expect(resets).toEqual(['the page was left']);

        // Its close, when it comes, sets nothing off; nor does a frame while the page is hidden.
        FakeSocket.all[0]!.drop(1001);
        transport.post(frame(5));
        expect(FakeSocket.all).toHaveLength(1);
        expect(timers).toHaveLength(0);

        pageShow();
        FakeSocket.all[1]!.open();
        expect(FakeSocket.all[1]!.sent.map((sent) => (typeof sent === 'string' ? sent : decodeFrame(sent).channelId))).toEqual([5, '{"type":"showing","dashboard":"Kitchen"}']);
    });

    it('hears from the hub when one of its dashboards is saved (hub-usability.md HB-4)', () => {
        const { page } = fakePage();
        const transport = serverTransport(page)!;
        const heard: HubWord[] = [];
        const stop = transport.onHubWord((word) => heard.push(word));
        const socket = FakeSocket.all[0]!;

        socket.open();
        socket.onmessage?.({ data: '{"type":"changed","dashboard":"Kitchen","version":"abc"}' });
        socket.onmessage?.({ data: 'hello' });
        stop();
        socket.onmessage?.({ data: '{"type":"changed","dashboard":"Hall","version":"def"}' });

        expect(heard).toEqual([{ type: 'changed', dashboard: 'Kitchen', version: 'abc' }]);
    });

    it('reads the hub\'s word of a dashboard saved, renamed or deleted, and nothing else (HB-4, HB-6, HB-7)', () => {
        expect(hubWordOf('{"type":"changed","dashboard":"Kitchen","version":"abc","id":"a1"}')).toEqual({ type: 'changed', dashboard: 'Kitchen', version: 'abc', id: 'a1' });
        expect(hubWordOf('{"type":"renamed","dashboard":"Hall","from":"Kitchen","id":"a1"}')).toEqual({ type: 'renamed', dashboard: 'Hall', from: 'Kitchen', id: 'a1' });
        expect(hubWordOf('{"type":"deleted","dashboard":"Hall"}')).toEqual({ type: 'deleted', dashboard: 'Hall' });

        for (const text of ['hello', 'null', '{"type":"changed","dashboard":"Kitchen"}', '{"type":"renamed","dashboard":"Hall"}', '{"type":"showing","dashboard":"Kitchen","version":"abc"}', '{"type":"changed","dashboard":5,"version":"abc"}', '{"type":"deleted","dashboard":"Hall","id":5}']) {
            expect(hubWordOf(text)).toBeUndefined();
        }
    });

    it('says nothing of what it shows before the page says it', () => {
        const { page } = fakePage();
        serverTransport(page);
        FakeSocket.all[0]!.open();

        expect(FakeSocket.all[0]!.sent).toEqual([]);
    });

    it('turns the page\'s visibility into lifecycle events', () => {
        const { page, visibility } = fakePage();
        const transport = serverTransport(page)!;
        const events: string[] = [];
        transport.onFrame((bytes) => {
            const decoded = decodeFrame(bytes);
            events.push(`${decoded.type === FrameType.Event ? 'event' : 'other'} ${decoded.channelId} ${new TextDecoder().decode(decoded.payload)}`);
        });

        page.document.visibilityState = 'hidden';
        visibility();
        page.document.visibilityState = 'visible';
        visibility();
        expect(events).toEqual([
            'event 0 {"type":"lifecycle","state":"background"}',
            'event 0 {"type":"lifecycle","state":"foreground"}',
        ]);
    });
});

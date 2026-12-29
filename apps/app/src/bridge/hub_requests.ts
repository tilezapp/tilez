import type { Bridge, HttpRequest, HttpResponse } from '@tilez/bridge';
import { TILEZ_HUB_HISTORY_HOST } from '@tilez/drivers/manifests';
import type { ServerLink } from '../data/casa_server.ts';

// The Tilez Hub history driver's requests (docs/specs/data-logging.md DL-22), sent to this device's
// own hub. The driver may reach only a placeholder host (its manifest's); what goes there goes to the
// hub the way the app reaches it: a page served by the hub asks its own server (its session cookie;
// the hub's bridge cannot reach the hub's own machine), an app its paired hub with its token.

/** What the page's `fetch` gives that is needed here. */
type PageFetch = (path: string, init: { method: string; headers: Record<string, string>; credentials: 'same-origin'; cache: 'no-store' }) => Promise<{ status: number; headers: { forEach(callback: (value: string, key: string) => void) : void }; arrayBuffer() : Promise<ArrayBuffer> }>;

async function* once(bytes: Uint8Array) : AsyncIterable<Uint8Array> {
    yield bytes;
}

/** The bridge, with requests to the history driver's host sent to this device's hub (`linkOf`). */
export function withHubRequests(bridge: Bridge, linkOf: () => Promise<ServerLink | undefined>, pageFetch: PageFetch = (path, init) => fetch(path, init)) : Bridge {
    const request = async (call: HttpRequest) : Promise<HttpResponse> => {
        const url = new URL(call.url);

        if (url.hostname !== TILEZ_HUB_HISTORY_HOST) {
            return bridge.net.http.request(call);
        }

        const link = await linkOf();

        if (!link) {
            throw new Error('this device is not paired with a Tilez Hub');
        }

        const path = `${url.pathname}${url.search}`;

        if (link.kind === 'page') {
            const response = await pageFetch(path, { method: call.method, headers: call.headers ?? {}, credentials: 'same-origin', cache: 'no-store' });
            const headers: Record<string, string> = {};

            response.headers.forEach((value, key) => {
                headers[key] = value;
            });

            return { status: response.status, headers, body: once(new Uint8Array(await response.arrayBuffer())) };
        }

        return bridge.net.http.request({ ...call, url: new URL(path, link.url).href, headers: { ...call.headers, authorization: `Bearer ${link.token}` } });
    };

    return { ...bridge, net: { ...bridge.net, http: { request } } };
}

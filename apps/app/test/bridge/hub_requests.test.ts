import { describe, expect, it } from 'vitest';
import { createMockBridge, readAllBytes, type HttpRequest } from '@tilez/bridge';
import { withHubRequests } from '../../src/bridge/hub_requests.ts';

// The Tilez Hub history driver's requests, sent to this device's hub (data-logging.md DL-22).

const HISTORY = 'https://hub.tilez.invalid/api/hub/history?value=abc&period=24h';

function bridgeRecording() {
    const requests: HttpRequest[] = [];
    const bridge = createMockBridge({
        http: async (request) => {
            requests.push(request);

            return { status: 200, body: new TextEncoder().encode('{"readings":[]}') };
        },
    });

    return { bridge, requests };
}

describe("the history driver's requests, to this device's hub", () => {
    it("go to the app's paired hub with its token", async () => {
        const { bridge, requests } = bridgeRecording();
        const routed = withHubRequests(bridge, async () => ({ kind: 'app', url: 'http://10.0.0.5:8080/', token: 'made-up-token' }));
        const response = await routed.net.http.request({ method: 'GET', url: HISTORY, headers: { accept: 'application/json' } });

        expect(requests).toEqual([{ method: 'GET', url: 'http://10.0.0.5:8080/api/hub/history?value=abc&period=24h', headers: { accept: 'application/json', authorization: 'Bearer made-up-token' } }]);
        expect(new TextDecoder().decode(await readAllBytes(response.body))).toBe('{"readings":[]}');
    });

    it("go to the page's own server, which the hub's bridge could not reach", async () => {
        const { bridge, requests } = bridgeRecording();
        const asked: string[] = [];
        const routed = withHubRequests(bridge, async () => ({ kind: 'page' }), async (path, init) => {
            asked.push(`${init.method} ${path} ${init.credentials}`);

            return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), arrayBuffer: async () => new TextEncoder().encode('{}').buffer };
        });
        const response = await routed.net.http.request({ method: 'GET', url: HISTORY });

        expect(asked).toEqual(['GET /api/hub/history?value=abc&period=24h same-origin']);
        expect(response.headers).toEqual({ 'content-type': 'application/json' });
        expect(requests).toEqual([]);
    });

    it('leave other requests alone, and fail where the device has no hub', async () => {
        const { bridge, requests } = bridgeRecording();
        const routed = withHubRequests(bridge, async () => undefined);

        await routed.net.http.request({ method: 'GET', url: 'http://10.0.0.20/apps/api/1/devices' });
        expect(requests.map((request) => request.url)).toEqual(['http://10.0.0.20/apps/api/1/devices']);
        await expect(routed.net.http.request({ method: 'GET', url: HISTORY })).rejects.toThrow('this device is not paired with a Tilez Hub');
    });
});

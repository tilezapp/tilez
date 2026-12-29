import { createBridgeClient, type Bridge } from '@tilez/bridge';
import { serverLink } from '../data/casa_server.ts';
import { withHubRequests } from './hub_requests.ts';
import { withPageWakeLock } from './page_wake_lock.ts';
import { serverTransport, type BrowserPage, type HubWord } from './server_transport.ts';
import { detectTransport } from './transport.ts';

// The bridge of the hosting shell, or, in a browser (no shell announced itself), of the companion
// server that served the page.
const globals = globalThis as unknown as Record<string, unknown>;
const pageTransport = globals.casaHost === undefined ? serverTransport(globals as unknown as BrowserPage) : null;
const transport = globals.casaHost === undefined ? pageTransport : detectTransport(globals);

const client = transport ? createBridgeClient(transport, { log: (message) => console.warn(message) }) : null;

const shellBridge: Bridge | null = client && globals.casaHost === undefined ? withPageWakeLock(client, globalThis as unknown as Parameters<typeof withPageWakeLock>[1]) : client;

/**
 * The bridge; null when the page runs where there is none (a page opened from a file, say). In a
 * browser, the page keeps the screen on itself. The Tilez Hub history driver's requests go to this
 * device's hub (data-logging.md DL-22).
 */
export const bridge: Bridge | null = shellBridge ? withHubRequests(shellBridge, () => serverLink(shellBridge)) : null;

/**
 * A page of the Tilez Hub tells it which of the hub's dashboards it shows, if any (hub-usability.md
 * HB-18), over its bridge connection; elsewhere this does nothing (an app tells its hub itself:
 * hub_presence.ts).
 */
export function tellHubShowing(dashboard: string | undefined) : void {
    pageTransport?.tellShowing(dashboard);
}

/**
 * A page of the Tilez Hub hears from it when one of the hub's dashboards is saved, renamed or deleted
 * (hub-usability.md HB-4, HB-6, HB-7); elsewhere it never does (an app hears it in the answers to its
 * reports: hub_presence.ts).
 */
export function onHubWord(listener: (word: HubWord) => void) : () => void {
    return pageTransport?.onHubWord(listener) ?? (() => undefined);
}

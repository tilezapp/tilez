import type { ServerLink } from '../data/casa_server.ts';

// The hub's address for Add a browser or app (hub-usability.md HB-16): the one this page reaches it
// by, which works for the other browsers on the home network too, unless it is this computer's own.

/** The address this page reaches the hub by: a browser's own, or the app's link to the hub; no slash at its end. */
export function hubAddressOf(link: ServerLink, origin: string) : string {
    return (link.kind === 'page' ? origin : link.url).replace(/\/+$/, '');
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether an address reaches only the computer it is opened on: `localhost` and its kin. */
export function isThisComputerOnly(address: string) : boolean {
    let host: string;

    try {
        host = new URL(address).hostname;
    } catch {
        // Not an address at all: nothing to warn about.
        return false;
    }

    return LOOPBACK.has(host) || host.endsWith('.localhost');
}

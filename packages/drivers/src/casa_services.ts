import type { HostResponse } from '@tilez/driver-sdk';

// What the Tilez drivers of a public server's services share (docs/specs/public-services.md): where
// they are, and the server's refusals in words a user can act on. Anyone may call them, without a
// key; a connection from before 2026-12-26 still has a `serviceKey`, which is ignored.

export const SERVICE_TIMEOUT_MS = 15_000;

/**
 * Where the services are: always Tilez Cloud, not a setting (the owner, issue #45). A connection's
 * `server`, from before, is ignored.
 */
export const TILEZ_CLOUD_URL = 'https://cloud.tilezapp.com';

/** Its host, the only one these drivers may reach. */
export const TILEZ_CLOUD_HOST = 'cloud.tilezapp.com';

/** Why the server said no to the service `what` ("prices", "weather"). */
export async function serviceRefusal(response: HostResponse, what: string) : Promise<string> {
    let said = '';
    try {
        const body = (await response.json()) as { error?: unknown };
        said = typeof body.error === 'string' ? body.error : '';
    } catch {
        // Not JSON: the status alone.
    }

    switch (response.status) {
        case 404:
            return `This Tilez Hub has no ${what} service: Tilez Cloud has.`;
        default:
            return said === '' ? `The Tilez Hub answered ${response.status}` : said;
    }
}

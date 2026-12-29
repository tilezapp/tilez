import type { PairedClient } from '../data/casa_server.ts';

// What the admin page says of the browsers and apps that are online, and of what they show
// (hub-usability.md HB-11 to HB-13, HB-18). A hub from before HB-18 says neither: then nothing is
// said of it.

type Presence = Pick<PairedClient, 'name' | 'online' | 'showing'>;

/** Up to this many names are said; more are counted. */
const MOST_NAMED = 2;

/** "Kitchen", "Kitchen and Hall", "Kitchen, Hall and Office". */
export function namesText(names: readonly string[]) : string {
    const last = names.at(-1) ?? '';

    return names.length <= 1 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

const showingOf = (client: Presence) : readonly string[] => (client.online === true ? client.showing ?? [] : []);

/** A browser's or app's row, while it is online: "Shows Kitchen", or "No dashboard open". */
export function showingText(client: Presence) : string | undefined {
    if (client.online !== true) {
        return undefined;
    }

    const showing = showingOf(client);

    return showing.length === 0 ? 'No dashboard open' : `Shows ${namesText(showing)}`;
}

/** A dashboard's row, after when it changed: "shown on Kitchen tablet", "shown on 3 browsers and apps"; undefined when none shows it now. */
export function shownOnText(clients: readonly Presence[], dashboard: string) : string | undefined {
    const names = clients.filter((client) => showingOf(client).includes(dashboard)).map((client) => client.name);

    if (names.length === 0) {
        return undefined;
    }

    return `shown on ${names.length <= MOST_NAMED ? namesText(names) : `${names.length} browsers and apps`}`;
}

/** The overview's row: "5 joined this hub · Kitchen tablet shows Kitchen", "· 3 show a dashboard now". */
export function joinedText(clients: readonly Presence[]) : string {
    const joined = `${clients.length} joined this hub`;

    if (!clients.some((client) => client.online !== undefined)) {
        return joined;
    }

    const showing = clients.filter((client) => showingOf(client).length > 0);

    if (showing.length === 0) {
        return `${joined} · none shows a dashboard now`;
    }

    if (showing.length > MOST_NAMED) {
        return `${joined} · ${showing.length} show a dashboard now`;
    }

    return `${joined} · ${showing.map((client) => `${client.name} shows ${namesText(showingOf(client))}`).join(', ')}`;
}

import { useCallback, useEffect, useState } from 'react';
import type { Bridge } from '@tilez/bridge';
import { listDisplays, listPairedClients, type DisplayRequest, type JoinedDisplay, type PairedClients, type ServerLink } from '../data/casa_server.ts';

// The browsers, apps and displays that joined the hub, for the admin page's sections that show them,
// read again every few seconds while one is open: whether each is online, and what it shows, changes
// (hub-usability.md HB-18), and displays ask to join (displays.md DY-12).

const READ_EVERY_MS = 15_000;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export interface JoinedClients {
    /** Undefined until read; after a failure, what was read before. */
    listed: PairedClients | undefined;
    /** The displays' details, by client id, and the displays that ask to join. */
    displays: { byId: ReadonlyMap<string, JoinedDisplay>; requests: readonly DisplayRequest[] };
    error: string | undefined;
    /** Read once, or failed to be. */
    isRead: boolean;
    reload: () => Promise<void>;
}

const NO_DISPLAYS: JoinedClients['displays'] = { byId: new Map(), requests: [] };

export function useJoinedClients(shell: Bridge, link: ServerLink) : JoinedClients {
    const [listed, setListed] = useState<PairedClients | undefined>();
    const [displays, setDisplays] = useState(NO_DISPLAYS);
    const [error, setError] = useState<string | undefined>();
    const [isRead, setRead] = useState(false);

    const reload = useCallback(async () : Promise<void> => {
        try {
            const [clients, joined] = await Promise.all([listPairedClients(shell, link), listDisplays(shell, link)]);

            setListed(clients);
            setDisplays({ byId: new Map(joined.displays.map((display) => [display.id, display])), requests: joined.requests });
            setError(undefined);
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setRead(true);
        }
    }, [shell, link]);

    useEffect(() => {
        void reload();

        const timer = setInterval(() => void reload(), READ_EVERY_MS);

        return () => clearInterval(timer);
    }, [reload]);

    return { listed, displays, error, isRead, reload };
}

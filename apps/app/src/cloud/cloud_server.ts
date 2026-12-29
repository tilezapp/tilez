import { useEffect, useState } from 'react';
import type { Bridge } from '@tilez/bridge';
import { isCloudKind, isServerPage, readServerInfo } from '../data/casa_server.ts';

export interface CloudServer {
    /** Undefined while the server is asked. A page from a shell, from another kind of server, or from one that does not answer, is not. */
    isCloud: boolean | undefined;
    /** Whether it has accounts (`signIn` lists `account`). */
    hasAccounts: boolean;
}

/** Whether this page came from Tilez Cloud, and whether that has accounts. */
export function useCloudServer(bridge: Bridge | null) : CloudServer {
    const [server, setServer] = useState<CloudServer>({ isCloud: isServerPage() && bridge ? undefined : false, hasAccounts: false });

    useEffect(() => {
        if (!isServerPage() || !bridge) {
            return;
        }

        readServerInfo(bridge, { kind: 'page' }).then(
            (info) => setServer({ isCloud: isCloudKind(info?.kind), hasAccounts: info?.signIn.includes('account') ?? false }),
            () => setServer({ isCloud: false, hasAccounts: false }),
        );
    }, [bridge]);

    return server;
}

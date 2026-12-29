import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dashboard } from '@tilez/model';
import { bridge, onHubWord } from '../bridge/native_bridge.ts';
import type { HubWord } from '../bridge/server_transport.ts';
import type { ServerStore } from '../data/casa_server.ts';
import { changeOnServer, followRename, loadFromServer } from '../data/dashboard.ts';
import { toaster } from '../ui/chakra.tsx';

// Devices follow the hub's dashboard (docs/specs/hub-usability.md HB-1 to HB-7), and Tilez Cloud's
// (QHB-2: without its word, at the checks). What became of the dashboard shown is checked when
// it first shows, when the app comes back to the front, and when the hub says one of its dashboards
// was saved, renamed or deleted: over a page's bridge connection, or in the answer to an app's
// report (hub_presence.ts).
// - A new name is taken at once, in edit mode too: the dashboard is the same (HB-6).
// - Outside edit mode a newer version is taken in place, and nothing is said: on a wall tablet no one
//   would read it (HB-2). A deleted dashboard says so, and offers the others where it was (HB-7).
// - In edit mode a line says so at once, and Save asks (HB-3, HB-7, settings S-5); left without
//   saving, the newer version, or the deleted page, follows then.

/** In edit mode the hub's word waits this long: it may be of this device's own save, still being done. */
const EDITING_WAIT_MS = 2_000;
const ELSEWHERE_NOTICE = 'changed-elsewhere';
/** What happened to it elsewhere while it was edited, and where it is kept. */
interface Elsewhere {
    kind: 'changed' | 'deleted';
    store: ServerStore;
}

function noticeOf({ kind, store }: Elsewhere) : string {
    return kind === 'changed'
        ? 'This dashboard was changed elsewhere since you started editing. Save will ask which version to keep.'
        : `This dashboard was deleted ${store === 'cloud' ? 'in Tilez Cloud' : 'on the hub'} since you started editing. Save will ask what to do with your changes.`;
}

export interface FollowOptions {
    /** The dashboard shown; undefined until there is one. */
    shown: Dashboard | undefined;
    isEditing: boolean;
    foreground: boolean;
    /** A newer version, to show in place. */
    onNewer: (dashboard: Dashboard) => void;
    /** It has another name where it is kept, which its source has now. */
    onRenamed: (name: string) => void;
    /** It was deleted where it is kept. */
    onDeleted: (name: string, store: ServerStore) => void;
}

/** Follows the hub's dashboard; gives the check, for the hub's word an app's reports hear. */
export function useFollowHub(options: FollowOptions) : (word?: HubWord) => void {
    const latest = useRef(options);
    const [elsewhere, setElsewhere] = useState<Elsewhere | undefined>();
    const isChecking = useRef(false);
    const isAskedAgain = useRef(false);

    latest.current = options;

    const run = useCallback(async (word?: HubWord) : Promise<void> => {
        if (!bridge) {
            return;
        }

        if (isChecking.current) {
            isAskedAgain.current = true;

            return;
        }

        isChecking.current = true;

        try {
            const change = await changeOnServer(bridge, word);

            if (!change) {
                return;
            }

            if (change.kind === 'renamed') {
                await followRename(bridge, change.source.kind, change.source.name, change.to);
                latest.current.onRenamed(change.to);
                // The same dashboard under its new name; it may have a newer version too.
                isAskedAgain.current = true;

                return;
            }

            if (latest.current.isEditing) {
                // A delete outweighs a change: Save is to ask what to do with the edits.
                setElsewhere((current) => (current?.kind === 'deleted' ? current : { kind: change.kind === 'deleted' ? 'deleted' : 'changed', store: change.source.kind }));

                return;
            }

            if (change.kind === 'deleted') {
                latest.current.onDeleted(change.source.name, change.source.kind);

                return;
            }

            latest.current.onNewer(await loadFromServer(bridge, change.source.name, change.source.kind));
        } catch {
            // Not reached, or not read: the next check tries again.
        } finally {
            isChecking.current = false;

            if (isAskedAgain.current) {
                isAskedAgain.current = false;
                void run();
            }
        }
    }, []);

    const check = useCallback((word?: HubWord) : void => {
        if (word && latest.current.isEditing) {
            setTimeout(() => void run(word), EDITING_WAIT_MS);

            return;
        }

        void run(word);
    }, [run]);

    // When the dashboard first shows: the copy it started from may be an old one (HB-1).
    const hasShown = options.shown !== undefined;

    useEffect(() => {
        if (hasShown) {
            check();
        }
    }, [hasShown, check]);

    // Back in front.
    const wasForeground = useRef(options.foreground);

    useEffect(() => {
        if (options.foreground && !wasForeground.current) {
            check();
        }

        wasForeground.current = options.foreground;
    }, [options.foreground, check]);

    // The hub's word, over a page's connection.
    useEffect(() => onHubWord((word) => check(word)), [check]);

    // In edit mode a line says so until edit mode ends; then what became of it follows, unless Save settled it.
    useEffect(() => {
        if (elsewhere === undefined) {
            return;
        }

        if (!options.isEditing) {
            setElsewhere(undefined);
            check();

            return;
        }

        toaster.create({ id: ELSEWHERE_NOTICE, description: noticeOf(elsewhere), type: elsewhere.kind === 'deleted' ? 'warning' : 'info', duration: Infinity });

        return () => toaster.dismiss(ELSEWHERE_NOTICE);
    }, [elsewhere, options.isEditing, check]);

    return check;
}

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { readHubLogging, readHubUpdates, type AdminState, type HubLogging, type HubUpdates, type ServerInfo, type ServerLink } from '../data/casa_server.ts';
import { MenuSection, PanelList, PanelRow } from '../ui/menu_page.tsx';
import { navigate } from '../ui/route.ts';
import { useJoinedClients } from './joined_clients.ts';
import { bytesText } from './logging_section.tsx';
import { concernsOf, stateText } from './overview_state.ts';
import { joinedText } from './presence_words.ts';
import { plainVersion } from './hub_update_notes.ts';

// The hub at a glance (hub-usability.md HB-11): its name and version, one line of how it is doing,
// and a row for each thing worth a look, each opening its section; the browsers and apps with what
// they show now (HB-18). Each part is read on its own: one that fails leaves its row out, not the page.

/** What the overview has read so far; undefined while it is read, or where it could not be. */
interface Read {
    readonly updates?: HubUpdates | undefined;
    readonly logging?: HubLogging | undefined;
}

/** A button that opens a section of the admin page. */
function OpenButton({ section, children }: { section: string; children: ReactNode }) : ReactNode {
    return (
        <Button size="sm" variant="outline" onClick={() => navigate(`/admin/${section}`)}>
            {children}
        </Button>
    );
}

export function OverviewSection({ shell, link, info, admin, logs, onSetPassword }: { shell: Bridge; link: ServerLink; info: ServerInfo | undefined; admin: AdminState | undefined; logs: boolean; onSetPassword: () => void }) : ReactNode {
    const [read, setRead] = useState<Read>({});
    const [isLoading, setLoading] = useState(true);
    // Read again every few seconds: what they show changes.
    const clients = useJoinedClients(shell, link).listed?.clients;

    useEffect(() => {
        let isCurrent = true;

        const load = async () : Promise<void> => {
            // Each on its own: a hub with updates off, or logging off, still shows the rest.
            const [updates, logging] = await Promise.all([
                readHubUpdates(shell, link).catch(() => undefined),
                logs ? readHubLogging(shell, link).catch(() => undefined) : Promise.resolve(undefined),
            ]);

            if (isCurrent) {
                setRead({ updates, logging });
                setLoading(false);
            }
        };

        void load();

        return () => {
            isCurrent = false;
        };
    }, [shell, link, logs]);

    const failing = read.logging?.values.filter((value) => value.status === 'failing').length ?? 0;
    // Those being logged, as Data logging counts them: not turned off, and giving a number.
    const logged = read.logging?.values.filter((value) => value.status !== 'off' && value.status !== 'not a number').length ?? 0;
    const concerns = concernsOf(admin?.hasPassword, read.updates, failing);

    return (
        <MenuSection title="Overview" description="How this hub is doing, and what is worth a look.">
            <Stack gap="1">
                <Text fontSize="xl" fontWeight="semibold" data-hub-name>
                    {info?.name ?? 'Tilez Hub'}
                </Text>
                <Text color="fg.muted" fontSize="sm">
                    Tilez Hub {plainVersion(info?.version ?? '')}
                </Text>
                {isLoading ? null : (
                    <Text mt="2" data-hub-state>
                        {stateText(concerns)}
                    </Text>
                )}
            </Stack>
            <PanelList isLoading={isLoading}>
                {read.updates?.ready ? (
                    <PanelRow
                        icon="arrows-rotate"
                        title="An update is ready"
                        detail={`Tilez Hub ${plainVersion(read.updates.ready.version)}`}
                        actions={<OpenButton section="settings">See it</OpenButton>}
                        data-overview="update"
                    />
                ) : null}
                {admin?.hasPassword === false ? (
                    <PanelRow
                        icon="lock"
                        title="No admin password yet"
                        detail="Anyone who uses this hub can open this page"
                        actions={
                            <Button size="sm" variant="outline" onClick={onSetPassword}>
                                Set one
                            </Button>
                        }
                        data-overview="password"
                    />
                ) : null}
                {failing > 0 ? (
                    <PanelRow
                        icon="triangle-exclamation"
                        title={`${failing} value${failing === 1 ? '' : 's'} fail${failing === 1 ? 's' : ''} to log`}
                        detail="Data logging says why"
                        actions={<OpenButton section="logging">See them</OpenButton>}
                        data-overview="failing"
                    />
                ) : null}
                {clients === undefined ? null : (
                    <PanelRow
                        icon="laptop-mobile"
                        title="Browsers and apps"
                        detail={joinedText(clients)}
                        actions={<OpenButton section="devices">See them</OpenButton>}
                        data-overview="joined"
                    />
                )}
                {read.logging ? (
                    <PanelRow
                        icon="chart-line"
                        title="Data logging"
                        detail={`${logged} value${logged === 1 ? '' : 's'} logged${read.logging.historyBytes === undefined ? '' : `, ${bytesText(read.logging.historyBytes)} of history`}`}
                        actions={<OpenButton section="logging">See it</OpenButton>}
                        data-overview="history"
                    />
                ) : null}
            </PanelList>
        </MenuSection>
    );
}

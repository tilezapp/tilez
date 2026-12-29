import { useEffect, useState, type ReactNode } from 'react';
import { Button, Spinner, Stack, Text } from '@chakra-ui/react';
import { bridge } from '../bridge/native_bridge.ts';
import { listServerDashboards, serverLink, type ServerDashboard, type ServerStore } from '../data/casa_server.ts';
import { announceDashboard, loadFromServer } from '../data/dashboard.ts';
import { dashboardSlug, tabDashboard } from '../data/tab_dashboard.ts';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { goToSettings } from '../settings/settings_navigation.ts';
import { ChromeError } from '../ui/chrome_page.tsx';

// A dashboard deleted where it was kept, the Tilez Hub or Tilez Cloud, where a device showed it
// (docs/specs/hub-usability.md HB-7, QHB-2): it says so, and offers the other dashboards there. A tab
// of its own (/dash/<name>) opens the one chosen at that dashboard's own address; the browser's
// dashboard (/dash) and an app take it in place.

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

const WHERE: Readonly<Record<ServerStore, { deleted: string; others: string }>> = {
    casa: { deleted: 'on the hub', others: 'On this Tilez Hub' },
    cloud: { deleted: 'in Tilez Cloud', others: 'In your home on Tilez Cloud' },
};

export function DeletedPage({ name, store }: { name: string; store: ServerStore }) : ReactNode {
    const [others, setOthers] = useState<ServerDashboard[] | undefined>();
    const [error, setError] = useState<string | undefined>();
    const [opening, setOpening] = useState<string | undefined>();

    const load = async () : Promise<void> => {
        const link = bridge ? await serverLink(bridge, store) : undefined;

        if (!bridge || !link) {
            setOthers([]);

            return;
        }

        try {
            setError(undefined);
            setOthers(await listServerDashboards(bridge, link));
        } catch (caught) {
            setError(messageOf(caught));
        }
    };

    useEffect(() => {
        void load();
        // Once, as the page shows; "Try again" reads them again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const open = async (other: string) : Promise<void> => {
        if (store === 'casa' && tabDashboard() !== undefined) {
            location.assign(`/dash/${dashboardSlug(other)}`);

            return;
        }

        if (!bridge) {
            return;
        }

        setOpening(other);

        try {
            announceDashboard(await loadFromServer(bridge, other, store));
        } catch (caught) {
            setError(messageOf(caught));
            setOpening(undefined);
        }
    };

    return (
        <Stack className="chrome" p="6" gap="5" maxW="lg" mx="auto" mt={{ base: '6', md: '16' }} data-deleted-dashboard={name}>
            <Stack gap="1">
                <Text fontSize="xl" fontWeight="semibold">
                    "{name}" was deleted {WHERE[store].deleted}
                </Text>
                <Text color="fg.muted">Open another dashboard, or make one in the settings.</Text>
            </Stack>
            {error ? (
                <Stack gap="2" alignItems="flex-start">
                    <ChromeError text={error} />
                    <Button size="sm" variant="outline" onClick={() => void load()}>
                        Try again
                    </Button>
                </Stack>
            ) : null}
            {others === undefined && !error ? <Spinner color="fg.muted" /> : null}
            {others && others.length > 0 ? (
                <SettingsGroup title={WHERE[store].others}>
                    {others.map((entry) => (
                        <SettingsRow
                            key={entry.name}
                            icon="table-cells-large"
                            title={entry.name}
                            onClick={() => void open(entry.name)}
                            end={opening === entry.name ? <Spinner size="sm" /> : undefined}
                        />
                    ))}
                </SettingsGroup>
            ) : null}
            {others && others.length === 0 ? <Text>There are no other dashboards there.</Text> : null}
            <Button alignSelf="flex-start" variant="outline" onClick={() => goToSettings('dashboards')}>
                Settings
            </Button>
        </Stack>
    );
}

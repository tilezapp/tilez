import { useEffect, useState, type ReactNode } from 'react';
import { Box, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { CLOUD_PATH, describeServer, describeServerInfo, isServerPage, readServerInfo, SERVER_PATH, serverLink, type ServerInfo, type ServerLink } from '../data/casa_server.ts';
import { readStoreSettings, settleNewDashboardPlace, writeStoreSettings } from '../data/stores.ts';
import { IconTile } from '../ui/brand.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { toaster } from '../ui/chakra.tsx';
import { CloudHomePart } from './cloud_home_part.tsx';
import { MoveDashboardsDialog } from './move_dashboards_dialog.tsx';
import { PlaceChoices, type PlaceKind } from './place_choices.tsx';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';
import { StorePart } from './store_part.tsx';

// Settings → Dashboard storage (docs/specs/accounts-and-storage.md AS-21; the owner, 2026-11-06, "as
// described", then named "Dashboard storage": "Places" read as rooms of a house):
// where this device's dashboards are kept, each place with what can be done there: this device; the
// Tilez Hub (unlink it); the home on Tilez Cloud (its devices, Add a device, the login, Leave, Delete);
// a web address (remove it); and Add a place. No current store to choose: a new dashboard goes where
// the others are (AS-10, `settleNewDashboardPlace`). In a browser, the page of before: its only place
// is the hub that served it (ST-6).

type Unlinking = 'casa' | 'cloud' | 'url';

const UNLINK_TEXTS: Record<Unlinking, { title: string; message: string; confirm: string }> = {
    casa: { title: 'Unlink this hub?', message: 'Its dashboards stay on the hub; this device no longer shows them. You can link it again with Add storage.', confirm: 'Unlink' },
    cloud: { title: 'Unlink Tilez Cloud?', message: 'Your home and its dashboards stay on Tilez Cloud; this device no longer shows them.', confirm: 'Unlink' },
    url: { title: 'Remove the web address?', message: 'This device no longer shows the dashboard at that address. The file itself stays where it is.', confirm: 'Remove' },
};

/** A place's name over its groups: its icon on a green tile, its name, a line of detail. */
function PlaceHeading({ icon, title, detail }: { icon: string; title: string; detail?: string | undefined }) : ReactNode {
    return (
        <HStack gap="3" px="1">
            <IconTile name={icon} size={32} />
            <Box minW="0">
                <Text fontWeight="semibold" fontSize="lg">{title}</Text>
                {detail ? <Text fontSize="sm" color="fg.muted" truncate>{detail}</Text> : null}
            </Box>
        </HStack>
    );
}

interface Linked {
    hub: ServerLink | undefined;
    hubInfo: ServerInfo | undefined;
    cloud: ServerLink | undefined;
    url: string | undefined;
}

export function StoragePart({ shell, onChanged }: { shell: Bridge; onChanged: () => void }) : ReactNode {
    const [linked, setLinked] = useState<Linked>();
    const [revision, setRevision] = useState(0);
    const [unlinking, setUnlinking] = useState<Unlinking>();
    /** Just linked: the question to move this device's dashboards there (AS-12, AS-15). */
    const [moving, setMoving] = useState<'casa' | 'cloud'>();

    useEffect(() => {
        let isCurrent = true;

        void (async () => {
            const hub = await serverLink(shell);
            const cloud = await serverLink(shell, 'cloud');
            const [hubInfo, settings] = await Promise.all([
                hub ? readServerInfo(shell, hub).catch(() => undefined) : undefined,
                readStoreSettings(shell),
            ]);

            if (isCurrent) {
                setLinked({ hub, hubInfo, cloud, url: settings.url?.url });
            }
        })();

        return () => {
            isCurrent = false;
        };
    }, [shell, revision]);

    if (isServerPage()) {
        return <StorePart shell={shell} onChanged={onChanged} />;
    }

    if (!linked) {
        return <Spinner m="4" />;
    }

    /** A place linked or unlinked: where new dashboards go is said again, and the page and the list of parts show it. */
    const changed = async () : Promise<void> => {
        await settleNewDashboardPlace(shell);
        setRevision((value) => value + 1);
        onChanged();
    };

    const unlink = async (place: Unlinking) : Promise<void> => {
        if (place === 'casa') {
            await shell.storage.remove(SERVER_PATH);
        } else if (place === 'cloud') {
            await shell.storage.remove(CLOUD_PATH);
        } else {
            const settings = await readStoreSettings(shell);

            await writeStoreSettings(shell, { ...settings, current: settings.current === 'url' ? 'device' : settings.current, url: undefined });
        }

        await changed();
    };

    const unlinked: PlaceKind[] = [...(linked.hub ? [] : ['hub' as const]), ...(linked.cloud ? [] : ['cloud' as const]), ...(linked.url ? [] : ['url' as const])];

    return (
        <Stack gap="8" colorPalette="tilez" data-testid="storage">
            <Text color="fg.muted">Where this device's dashboards are kept. Home lists them all; a new one goes where the others are.</Text>

            <Stack gap="3">
                <PlaceHeading icon="mobile-screen" title="This device" detail="Dashboards kept on this device only" />
            </Stack>

            {linked.hub ? (
                <Stack gap="3" data-testid="place-hub">
                    <PlaceHeading icon="server" title="Your Tilez Hub" detail={describeServer(linked.hub)} />
                    <SettingsGroup>
                        {linked.hubInfo ? <SettingsRow title="Version" detail={describeServerInfo(linked.hubInfo)} /> : null}
                        <SettingsRow icon="link-slash" title="Unlink this hub" detail="Its dashboards stay on the hub" opens={false} onClick={() => setUnlinking('casa')} />
                    </SettingsGroup>
                </Stack>
            ) : null}

            {linked.cloud ? (
                <Stack gap="5" data-testid="place-cloud">
                    <PlaceHeading icon="cloud" title="Tilez Cloud" detail="Your home" />
                    <CloudHomePart shell={shell} link={linked.cloud} onChanged={() => void changed()} />
                </Stack>
            ) : null}

            {linked.url ? (
                <Stack gap="3" data-testid="place-url">
                    <PlaceHeading icon="globe" title="A web address" detail={linked.url} />
                    <SettingsGroup note="Read-only: to change it, change the file at that address.">
                        <SettingsRow icon="trash" title="Remove the web address" opens={false} color="#f87171" onClick={() => setUnlinking('url')} />
                    </SettingsGroup>
                </Stack>
            ) : null}

            {unlinked.length > 0 ? (
                <Stack gap="3" data-testid="add-storage">
                    <Text fontSize="xs" fontWeight="semibold" color="casa.groupTitle" textTransform="uppercase" letterSpacing="wider" px="3">
                        Add storage
                    </Text>
                    <PlaceChoices
                        shell={shell}
                        kinds={unlinked}
                        wording="add"
                        onLinked={async (store) => {
                            await changed();
                            toaster.create({ description: store === 'cloud' ? 'This device is in your home on Tilez Cloud now.' : store === 'casa' ? 'Your Tilez Hub is linked.' : 'The web address is added.', type: 'success' });

                            if (store !== 'url') {
                                setMoving(store);
                            }
                        }}
                    />
                </Stack>
            ) : null}

            {moving ? (
                <MoveDashboardsDialog
                    shell={shell}
                    to={moving}
                    onDone={() => {
                        setMoving(undefined);
                        // Moved: where new ones go may change with them (AS-10).
                        void changed();
                    }}
                />
            ) : null}
            {unlinking ? (
                <ConfirmDialog
                    title={UNLINK_TEXTS[unlinking].title}
                    message={UNLINK_TEXTS[unlinking].message}
                    confirm={UNLINK_TEXTS[unlinking].confirm}
                    cancel="Keep it"
                    onConfirm={() => {
                        const place = unlinking;

                        setUnlinking(undefined);
                        void unlink(place);
                    }}
                    onCancel={() => setUnlinking(undefined)}
                />
            ) : null}
        </Stack>
    );
}

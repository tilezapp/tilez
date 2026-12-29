import { useEffect, useState, type ReactNode } from 'react';
import { Button, HStack, Input, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { announceDashboard, DashboardError, fetchFromUrl, isUnencryptedUrl, keepNewDashboard, suggestedName } from '../data/dashboard.ts';
import { freeDeviceName } from '../data/device_store.ts';
import { readStoreSettings, settleNewDashboardPlace, type WritableStore } from '../data/stores.ts';
import { NewDashboardForm } from '../settings/new_dashboard_form.tsx';
import { PlaceChoices, type LinkedStore, type PlaceKind } from '../settings/place_choices.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { navigate } from '../ui/route.ts';
import { TECHNICAL_FIELD } from '../forms/technical_field.ts';

// Home's "+" (docs/specs/accounts-and-storage.md AS-7; the owner, 2026-11-06), to add a
// dashboard or make a new one: Create a new dashboard; Load a dashboard from… the places
// this device is not linked to yet (a hub, Tilez Cloud), whose dashboards are then on Home, and not
// offered at all once both are; Import a dashboard from a web address, kept as a copy. A new or an
// imported one is kept where the others are (AS-10) and opens.

type View = 'choose' | 'new' | 'load' | 'import';

function messageOf(error: unknown) : string {
    const issues = error instanceof DashboardError ? error.issues.map((issue) => `\n- ${issue}`).join('') : '';

    return `${error instanceof Error ? error.message : String(error)}${issues}`;
}

const TITLES: Record<View, string> = {
    choose: 'Add a dashboard',
    new: 'New dashboard',
    load: 'Load a dashboard',
    import: 'Import a dashboard',
};

export interface AddDashboardDialogProps {
    shell: Bridge;
    /** The places this device is not linked to yet; none: no "Load a dashboard from…". */
    unlinked: readonly PlaceKind[];
    /** Linked to a place: its dashboards are on Home now. */
    onLinked: (store: LinkedStore) => void;
    onClose: () => void;
}

export function AddDashboardDialog({ shell, unlinked, onLinked, onClose }: AddDashboardDialogProps) : ReactNode {
    const [view, setView] = useState<View>('choose');
    /** Where a new or imported dashboard is kept: the current place, as the others (AS-10). */
    const [store, setStore] = useState<WritableStore>();
    const [url, setUrl] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();

    useEffect(() => {
        let isCurrent = true;

        void readStoreSettings(shell).then((settings) => {
            if (isCurrent) {
                setStore(settings.current === 'casa' || settings.current === 'cloud' ? settings.current : 'device');
            }
        });

        return () => {
            isCurrent = false;
        };
    }, [shell]);

    /** A dashboard made or imported: it is shown, Home closed. */
    const opened = (dashboard: Parameters<typeof announceDashboard>[0]) : void => {
        announceDashboard(dashboard);
        onClose();
        navigate('/');
    };

    const importFromUrl = async () : Promise<void> => {
        if (!store) {
            return;
        }

        setBusy(true);
        setError(undefined);

        try {
            const text = await fetchFromUrl(shell, { url: url.trim() });
            const suggested = suggestedName(new URL(url.trim()).pathname, 'Imported');
            const name = store === 'device' ? await freeDeviceName(shell, suggested) : suggested;

            opened(await keepNewDashboard(shell, text, store, name));
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(false);
        }
    };

    const linked = async (kind: LinkedStore) : Promise<void> => {
        // Its dashboards are on Home; a new one is kept where the others are (AS-10).
        await settleNewDashboardPlace(shell);
        onLinked(kind);
    };

    const back = (
        <Button variant="plain" size="sm" color="tilez.fg" alignSelf="flex-start" px="0" onClick={() => {
            setError(undefined);
            setView('choose');
        }}>
            ‹ Back
        </Button>
    );

    return (
        <ChromeDialog title={TITLES[view]} onClose={onClose} fillsPhone focusesField={false}>
            <Stack gap="4" colorPalette="tilez" data-testid="add-dashboard">
                {view === 'choose' ? (
                    <SettingsGroup>
                        <SettingsRow icon="plus" tile title="Create a new dashboard" detail="An empty one, or a copy of one you have" onClick={() => setView('new')} data-testid="add-new" />
                        {unlinked.length > 0 ? (
                            <SettingsRow
                                icon="download"
                                tile
                                title="Load a dashboard from…"
                                detail={unlinked.length === 2 ? 'A Tilez Hub in your home, or Tilez Cloud' : unlinked[0] === 'hub' ? 'A Tilez Hub in your home' : 'Tilez Cloud'}
                                onClick={() => setView('load')}
                                data-testid="add-load"
                            />
                        ) : null}
                        <SettingsRow icon="globe" tile title="Import a dashboard" detail="From a web address" onClick={() => setView('import')} data-testid="add-import" />
                    </SettingsGroup>
                ) : view === 'new' ? (
                    <Stack gap="4">
                        {back}
                        {store ? <NewDashboardForm shell={shell} store={store} onCreated={opened} /> : <Spinner />}
                    </Stack>
                ) : view === 'load' ? (
                    <Stack gap="4">
                        {back}
                        <Text color="fg.muted">Where is it kept?</Text>
                        <PlaceChoices shell={shell} kinds={unlinked} onLinked={linked} />
                    </Stack>
                ) : (
                    <Stack gap="3">
                        {back}
                        <Text color="fg.muted">The address of a dashboard's file. A copy is kept with your other dashboards.</Text>
                        <HStack align="flex-start">
                            <Input
                                size="lg"
                                type="url"
                                autoFocus
                                inputMode="url"
                                {...TECHNICAL_FIELD}
                                placeholder="https://example.com/dashboard.json"
                                value={url}
                                aria-label="Web address"
                                onChange={(event) => setUrl(event.target.value)}
                                onKeyDown={(event) => event.key === 'Enter' && url.trim() !== '' && void importFromUrl()}
                            />
                            <Button size="lg" disabled={url.trim() === '' || !store} loading={busy} onClick={() => void importFromUrl()}>
                                Import
                            </Button>
                        </HStack>
                        {isUnencryptedUrl(url) ? <ChromeNote status="warning" text="This address is not encrypted (http:): anyone on the way can read or change the dashboard." /> : null}
                    </Stack>
                )}
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

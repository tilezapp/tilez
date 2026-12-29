import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Image, Spinner, Stack, Text, useBreakpointValue } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { BUILT_IN_DASHBOARD_TEMPLATES, type DashboardTemplate } from '@tilez/model';
import { isServerPage } from '../data/casa_server.ts';
import { DashboardError, announceDashboard, createDashboard, keepNewDashboard, loadFromServer, suggestedName } from '../data/dashboard.ts';
import { freeDeviceName } from '../data/device_store.ts';
import { listStore, readStoreSettings, writeStoreSettings, type StoreEntry, type StoreSettings, type WritableStore } from '../data/stores.ts';
import { LibraryTemplates, TemplateGrid } from '../editing/dashboard_template_picker.tsx';
import { requestEditMode } from '../editing/editor.tsx';
import { PictureBackdrop } from '../ui/brand.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { DEMO_DASHBOARDS, demoName, type DemoVersion } from './demo_dashboard.ts';
import { PlaceChoices } from './place_choices.tsx';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';

// The first start, while this device has no dashboard (docs/specs/accounts-and-storage.md AS-1 to
// AS-3): the app's name and three buttons, nothing else: Try the demo, Load a dashboard, New
// dashboard. Load a dashboard offers two places (the owner): a local Tilez Hub (those found in the
// home, used at once as settings FS-3, or by its address) and Tilez Cloud, in place: into a home there is,
// with a device's code or the home's login; not Create your home, which loads nothing (the owner,
// 2026-11-06). In a browser, which a Tilez
// Hub served, that server's dashboards to choose from (settings FS-5).

const TAGLINE = 'Your home on one screen';
const OWN_NAME = 'My home';

/** The first screen's other buttons: they stand out over the picture, a frosted dark with a light edge. */
const OVER_PICTURE = {
    variant: 'outline',
    color: 'white',
    bg: 'rgba(0, 0, 0, 0.55)',
    borderColor: 'whiteAlpha.400',
    backdropFilter: 'blur(6px)',
    _hover: { bg: 'rgba(19, 69, 0, 0.55)', borderColor: 'tilez.fg' },
} as const;

function messageOf(error: unknown) : string {
    const issues = error instanceof DashboardError ? error.issues.map((issue) => `\n- ${issue}`).join('') : '';

    return `${error instanceof Error ? error.message : String(error)}${issues}`;
}

export function FirstStartPage({ shell }: { shell: Bridge }) : ReactNode {
    const isOnServer = isServerPage();
    const [settings, setSettings] = useState<StoreSettings>();
    /** The dashboards of the Tilez Hub this device uses: in a browser at once, in an app once paired; or of its home on Tilez Cloud. */
    const [serverDashboards, setServerDashboards] = useState<StoreEntry[]>();
    /** Whose dashboards those are. */
    const [listedStore, setListedStore] = useState<'casa' | 'cloud'>('casa');
    /** In a home on Tilez Cloud that has no dashboards yet: said on the first screen. */
    const [isHomeReady, setHomeReady] = useState(false);
    /** What is being done: 'demo', 'own', 'import', a server's name or a dashboard's. */
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    /** "Load a dashboard" open: where from (AS-2). */
    const [isLoading, setLoading] = useState(false);
    // New dashboard's one question: its look (style-templates spec SY-8, the owner).
    const [isChoosingLook, setChoosingLook] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    // The phone's version where the app shows the phone's menu (dashboard_app.tsx), else the tablet's.
    const fitting: DemoVersion = useBreakpointValue({ base: true, md: false }, { ssr: false }) ? 'phone' : 'tablet';

    useEffect(() => {
        let isCurrent = true;

        void (async () => {
            const read = await readStoreSettings(shell);

            if (!isCurrent) {
                return;
            }

            setSettings(read);

            if (isOnServer) {
                const listed = await listStore(shell, 'casa').catch(() => []);

                if (isCurrent) {
                    setServerDashboards(listed);
                }
            }
        })();

        return () => {
            isCurrent = false;
        };
    }, [shell, isOnServer]);

    // New dashboards go to the current store: this device on a fresh install, the server in a browser.
    const store: WritableStore = settings?.current === 'casa' || settings?.current === 'cloud' ? settings.current : 'device';

    /** Runs one of the page's actions, showing what it is busy with and what went wrong. */
    const run = async (what: string, action: () => Promise<void>) : Promise<void> => {
        setBusy(what);
        setError(undefined);

        try {
            await action();
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    const takenNames = async () : Promise<string[]> => {
        const entries = await listStore(shell, store).catch(() => []);

        return entries.map((entry) => entry.name);
    };

    const tryDemo = () : Promise<void> =>
        run('demo', async () => {
            announceDashboard(await keepNewDashboard(shell, DEMO_DASHBOARDS[fitting], store, demoName(await takenNames())));
        });

    /**
     * "My home", laid out for the window it starts in, with the look picked, opened in edit mode (FS-4,
     * QF-2; style-templates SY-8). The look is the only question: the rest are the defaults (the owner).
     */
    const makeOwn = (template: DashboardTemplate) : Promise<void> =>
        run('own', async () => {
            const grid = fitting === 'phone' ? { columns: 4 } : { columns: 64, rows: 64 };
            const name = store === 'device' ? await freeDeviceName(shell, OWN_NAME) : OWN_NAME;
            const dashboard = await createDashboard(shell, grid, store, name, template);

            requestEditMode();
            announceDashboard(dashboard);
        });

    const importFile = (file: File | undefined) : Promise<void> =>
        run('import', async () => {
            if (!file) {
                return;
            }

            const suggested = suggestedName(file.name, 'Imported');
            const name = store === 'device' ? await freeDeviceName(shell, suggested) : suggested;

            announceDashboard(await keepNewDashboard(shell, await file.text(), store, name));
        });

    const open = (name: string) : Promise<void> =>
        run(name, async () => {
            announceDashboard(await loadFromServer(shell, name, listedStore));
        });

    /**
     * Paired: the server is the current store, and its one dashboard opens; several are listed (FS-3).
     * A home on Tilez Cloud with none yet: back to the first screen, which says so.
     */
    const usePaired = async (paired: 'casa' | 'cloud' = 'casa') : Promise<void> => {
        const next: StoreSettings = { ...(settings ?? { current: 'device' }), current: paired };

        await writeStoreSettings(shell, next);
        setSettings(next);

        const listed = await listStore(shell, paired);
        const only = listed.length === 1 ? listed[0] : undefined;

        if (only) {
            announceDashboard(await loadFromServer(shell, only.name, paired));
            return;
        }

        if (paired === 'cloud' && listed.length === 0) {
            setLoading(false);
            setHomeReady(true);
            return;
        }

        setListedStore(paired);
        setServerDashboards(listed);
    };

    if (!settings) {
        return null;
    }

    const serverList = serverDashboards?.length ? (
        <SettingsGroup title={listedStore === 'cloud' ? 'In your home on Tilez Cloud' : isOnServer ? 'On this Tilez Hub' : 'On the Tilez Hub'}>
            {serverDashboards.map((entry) => (
                <SettingsRow
                    key={entry.name}
                    icon="table-cells-large"
                    tile
                    title={entry.name}
                    onClick={() => void open(entry.name)}
                    end={busy === entry.name ? <Spinner size="sm" /> : undefined}
                    data-testid={`dashboard-${entry.name}`}
                />
            ))}
        </SettingsGroup>
    ) : null;

    const header = (
        <Stack gap="3" align="center" textAlign="center">
            <Image src="./app-icon.svg" alt="" boxSize="20" borderRadius="2xl" />
            <Text fontSize="3xl" fontWeight="bold">
                Tilez
            </Text>
            <Text color="fg.muted">{TAGLINE}</Text>
        </Stack>
    );

    const fileField = (
        <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="import-file"
            onChange={(event) => {
                void importFile(event.target.files?.[0]);
                event.target.value = '';
            }}
        />
    );

    // Load a dashboard (AS-2): where from, one list.
    if (isLoading && !isOnServer) {
        return (
            <PictureBackdrop data-testid="load-page">
                <Stack gap="6" px={{ base: '4', md: '8' }} py={{ base: '10', md: '16' }} maxW="md" mx="auto">
                    <Button variant="plain" size="sm" alignSelf="flex-start" color="tilez.fg" px="0" onClick={() => setLoading(false)}>
                        ‹ Back
                    </Button>
                    <Stack gap="1">
                        <Text fontSize="2xl" fontWeight="bold">
                            Load a dashboard
                        </Text>
                        <Text color="fg.muted">Where is it kept?</Text>
                    </Stack>
                    {serverList}
                    {serverDashboards?.length === 0 ? <Text color="fg.muted">This hub has no dashboards yet.</Text> : null}
                    {serverDashboards === undefined ? <PlaceChoices shell={shell} kinds={['hub', 'cloud']} onLinked={(store) => (store === 'url' ? Promise.resolve() : usePaired(store))} /> : null}
                    {error ? <ChromeError text={error} /> : null}
                    {fileField}
                </Stack>
            </PictureBackdrop>
        );
    }

    return (
        <PictureBackdrop data-testid="first-start">
            <Stack gap="8" px={{ base: '4', md: '8' }} py={{ base: '10', md: '16' }} maxW="md" mx="auto">
                {header}
                {/* In a browser on a Tilez Hub, that hub's dashboards (settings FS-5). */}
                {isOnServer ? serverList : null}

                {isHomeReady ? <ChromeNote status="success" text="This device is in your home on Tilez Cloud, but the home has no dashboards yet. A new one is kept there." /> : null}

                {/* Dead simple (the owner): three buttons, nothing else (AS-1). */}
                <Stack gap="3">
                    <Button size="xl" boxShadow="0 8px 28px rgba(51, 156, 11, 0.35)" loading={busy === 'demo'} onClick={() => void tryDemo()}>
                        Try the demo
                    </Button>
                    <Button size="xl" {...OVER_PICTURE} onClick={() => (isOnServer ? fileInput.current?.click() : setLoading(true))} data-testid="load-dashboard">
                        Load a dashboard
                    </Button>
                    <Button size="xl" {...OVER_PICTURE} loading={busy === 'own'} onClick={() => setChoosingLook(true)}>
                        New dashboard
                    </Button>
                </Stack>

                {error ? <ChromeError text={error} /> : null}
                {fileField}
            </Stack>
            {isChoosingLook ? (
                <ChromeDialog title="New dashboard: its look" onClose={() => setChoosingLook(false)} focusesField={false} fillsPhone>
                    <Stack gap="3">
                        <Text fontSize="sm" color="fg.muted">
                            The background, the spacing and the style its tiles take. It can be changed later (Edit, Dashboard style).
                        </Text>
                        <TemplateGrid
                            templates={BUILT_IN_DASHBOARD_TEMPLATES}
                            onPick={(template) => {
                                setChoosingLook(false);
                                void makeOwn(template);
                            }}
                        />
                        <LibraryTemplates
                            onPick={(template) => {
                                setChoosingLook(false);
                                void makeOwn(template);
                            }}
                        />
                    </Stack>
                </ChromeDialog>
            ) : null}
        </PictureBackdrop>
    );
}

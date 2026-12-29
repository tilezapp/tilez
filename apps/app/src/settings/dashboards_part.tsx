import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, IconButton, Input, RadioGroup, Spinner, Stack, Text, useBreakpointValue } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';
import { isServerPage } from '../data/casa_server.ts';
import { DashboardError, announceDashboard, isBrowserDefault, keepNewDashboard, readBrowserDefault, readSource, setBrowserDefault, suggestedName, type BrowserDefault, type DashboardSource } from '../data/dashboard.ts';
import { isDashboardName } from '../data/device_store.ts';
import { listPlaces, openDashboard, type Place } from '../data/places.ts';
import { copyToStore, deleteFromStore, isServerStore, readStoreSettings, renameInStore, type StoreEntry, type StoreInfo, type StoreKind, type StoreSettings, type WritableStore } from '../data/stores.ts';
import { dashboardSlug, tabDashboard } from '../data/tab_dashboard.ts';
import { navigate, routeState } from '../ui/route.ts';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { toaster } from '../ui/chakra.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { DEMO_DASHBOARDS, DEMO_VERSIONS, demoName, type DemoVersion } from './demo_dashboard.ts';
import { NewDashboardForm } from './new_dashboard_form.tsx';
import { closeSettings } from './settings_navigation.ts';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';

// "Dashboards" (docs/specs/settings.md §4.3): every dashboard of every place this device is linked to,
// a group per place, as Home lists them (accounts-and-storage AS-4, AS-21; the owner, 2026-11-06: a
// list of the "current store" only was hard to understand). Choosing one shows it and closes the settings
// (DB-2); choosing the one shown loads it again. Any can be copied to another place (DB-7), and
// renamed and deleted where it is (DB-5, AS-5), but one at a web address. New dashboards, imported
// files and the demo go where the others are (AS-10; DB-3, DB-4, demo-dashboard DD-6 to DD-9). In a
// browser on a hub, choosing one opens it at /dash/<name>, and one is the browser's default, the one
// /dash loads, changed only by "Open at start", once "Make default" (the owner, 2026-11-06; hub-usability.md HB-9).

function messageOf(error: unknown) : string {
    const issues = error instanceof DashboardError ? error.issues.map((issue) => `\n- ${issue}`).join('') : '';

    return `${error instanceof Error ? error.message : String(error)}${issues}`;
}

/** Where a dashboard is kept, after "kept" or "copied to … ": "on this device". */
const WHERE_NEW: Record<WritableStore, string> = { device: 'on this device', casa: 'on your Tilez Hub', cloud: 'in Tilez Cloud' };
const FROM_PLACE: Record<WritableStore, string> = { device: 'from this device', casa: 'from your Tilez Hub', cloud: 'from Tilez Cloud' };

const keyOf = (kind: StoreKind, name: string) : string => `${kind}/${name}`;

/** Whether this device shows the dashboard: its place and name, or the web address. */
function isShown(source: DashboardSource | undefined, kind: StoreKind, name: string, url: string | undefined) : boolean {
    if (source?.kind !== kind) {
        return false;
    }

    return source.kind === 'url' ? source.url === url : source.name === name;
}

/** A name, and for a copy the store it goes to. */
export function NameDialog(props: {
    title: string;
    initial: string;
    stores?: StoreInfo[];
    action: string;
    onDone: (name: string, store: WritableStore) => Promise<string | undefined>;
    onClose: () => void;
}) : ReactNode {
    const [name, setName] = useState(props.initial);
    const first = props.stores?.[0]?.kind;
    const [store, setStore] = useState<WritableStore>(first !== undefined && isServerStore(first) ? first : 'device');
    const [problem, setProblem] = useState<string>();
    const [busy, setBusy] = useState(false);
    const isValid = isDashboardName(name.trim());

    const done = async () : Promise<void> => {
        setBusy(true);
        setProblem(await props.onDone(name.trim(), store));
        setBusy(false);
    };

    return (
        <ChromeDialog
            title={props.title}
            onClose={props.onClose}
            size="sm"
            footer={
                <>
                    <Button variant="outline" onClick={props.onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" disabled={!isValid} loading={busy} onClick={() => void done()}>
                        {props.action}
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                {props.stores && props.stores.length > 1 ? (
                    <RadioGroup.Root value={store} onValueChange={(details) => setStore(details.value === 'casa' || details.value === 'cloud' ? details.value : 'device')}>
                        <Stack gap="2">
                            {props.stores.map((entry) => (
                                <RadioGroup.Item key={entry.kind} value={entry.kind}>
                                    <RadioGroup.ItemHiddenInput />
                                    <RadioGroup.ItemIndicator />
                                    <RadioGroup.ItemText>
                                        {entry.title}
                                        {entry.detail ? ` (${entry.detail})` : ''}
                                    </RadioGroup.ItemText>
                                </RadioGroup.Item>
                            ))}
                        </Stack>
                    </RadioGroup.Root>
                ) : null}
                <Field.Root invalid={name.trim() !== '' && !isValid}>
                    <Field.Label>Name</Field.Label>
                    <Input aria-label="Name" autoFocus value={name} onChange={(event) => setName(event.target.value)} />
                    <Field.ErrorText>Letters, digits, spaces, ".", "_" and "-", at most 64.</Field.ErrorText>
                </Field.Root>
                {problem ? <ChromeError text={problem} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

type Target = { kind: StoreKind; entry: StoreEntry };

type Dialog =
    | { kind: 'new' }
    | { kind: 'demo' }
    | { kind: 'import'; text: string; suggested: string }
    | { kind: 'copy'; target: Target }
    | { kind: 'rename'; target: Target }
    | { kind: 'delete'; target: Target };

/** `isFirstStart`: on the first start, the demo is the version that fits the window; in the settings, the user chooses (DD-7). */
export function DashboardsPart({ shell, onChanged, isFirstStart = false }: { shell: Bridge; onChanged?: () => void; isFirstStart?: boolean }) : ReactNode {
    const [settings, setSettings] = useState<StoreSettings>();
    const [places, setPlaces] = useState<Place[]>();
    const [source, setSource] = useState<DashboardSource>();
    /** In a browser on a hub: the dashboard /dash loads. */
    const [browserDefault, setDefault] = useState<BrowserDefault>();
    const isBrowser = isServerPage();
    const [loading, setLoading] = useState<string>();
    const [error, setError] = useState<string>();
    const [dialog, setDialog] = useState<Dialog>();
    const [revision, setRevision] = useState(0);
    const fileInput = useRef<HTMLInputElement>(null);
    /** The dashboard whose actions (copy, rename, delete) are shown under it: its place and name. */
    const [expanded, setExpanded] = useState<string>();
    // The phone's version where the app shows the phone's menu (dashboard_app.tsx), else the tablet's.
    const fitting: DemoVersion = useBreakpointValue({ base: true, md: false }, { ssr: false }) ? 'phone' : 'tablet';

    useEffect(() => {
        let isCurrent = true;
        void (async () => {
            setError(undefined);
            const [read, found, shown, chosen] = await Promise.all([readStoreSettings(shell), listPlaces(shell), readSource(shell), isServerPage() ? readBrowserDefault(shell) : undefined]);
            if (isCurrent) {
                setSettings(read);
                setPlaces(found);
                setSource(shown);
                setDefault(chosen);
            }
        })();

        return () => {
            isCurrent = false;
        };
    }, [shell, revision]);

    const refresh = () : void => {
        setRevision((value) => value + 1);
        onChanged?.();
    };

    /** Shows a dashboard on the screen behind, and closes the settings (DB-2). */
    const show = (dashboard: Dashboard) : void => {
        // A browser tab at /dash/<name> shows the dashboard its path names: another one is another path (settings §4.7).
        if (tabDashboard() !== undefined) {
            void readSource(shell).then((shown) => location.assign(shown?.kind === 'casa' ? `/dash/${dashboardSlug(shown.name)}` : '/dash'));

            return;
        }

        // Over the start page there is no dashboard to show it in: to the browser's own, which it is now.
        if (routeState().overHome === true) {
            location.assign('/dash');

            return;
        }

        // Over Home there is no dashboard to show it in: to the dashboard, in place of the settings (AS-7).
        if (routeState().overAppHome === true) {
            navigate('/', { replace: true });

            return;
        }

        announceDashboard(dashboard);
        closeSettings();
    };

    const choose = async ({ kind, entry }: Target) : Promise<void> => {
        // A browser: the dashboard in this tab, at its own address; the default stays as it is.
        if (isBrowser && kind === 'casa') {
            location.assign(`/dash/${dashboardSlug(entry.name)}`);

            return;
        }

        setLoading(keyOf(kind, entry.name));
        setError(undefined);
        try {
            show(await openDashboard(shell, kind, entry.name));
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setLoading(undefined);
        }
    };

    if (!settings || !places) {
        return <Spinner m="4" />;
    }

    const writable = places.map((place) => place.store).filter((store) => store.isWritable);
    // Where a new, imported or demo dashboard goes: where the others are (accounts-and-storage AS-10).
    const newKind: WritableStore | undefined = settings.current === 'url' ? undefined : settings.current;
    const newPlace = places.find((place) => place.store.kind === newKind);
    const urlOf = settings.url?.url;

    /** Keeps the demo's version where new dashboards go, as an import (DD-8), and shows it. */
    const tryDemo = async (version: DemoVersion) : Promise<void> => {
        if (!newKind) {
            return;
        }

        setDialog(undefined);
        setLoading('demo');
        setError(undefined);
        try {
            show(await keepNewDashboard(shell, DEMO_DASHBOARDS[version], newKind, demoName((newPlace?.entries ?? []).map((entry) => entry.name))));
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setLoading(undefined);
        }
    };

    const importFile = async (file: File | undefined) : Promise<void> => {
        if (file) {
            setDialog({ kind: 'import', text: await file.text(), suggested: suggestedName(file.name, 'Imported') });
        }
    };

    return (
        <Stack gap="6">
            {places.map((place) => (
                <SettingsGroup
                    key={place.store.kind}
                    title={place.where}
                    note={place.store.kind === 'url' ? 'A web address can only be read: choose it to load it again. Editing it asks where to keep your version.' : undefined}
                >
                    {place.error ? <SettingsRow title={<Text as="span" color="fg.muted">Could not be reached</Text>} detail={place.error} /> : null}
                    {place.entries.length === 0 && !place.error ? <SettingsRow title={<Text as="span" color="fg.muted">No dashboards here yet</Text>} /> : null}
                    {place.entries.map((entry) => {
                        const target: Target = { kind: place.store.kind, entry };
                        const key = keyOf(place.store.kind, entry.name);
                        const isShownNow = isShown(source, place.store.kind, entry.name, urlOf);
                        const isChangeable = place.store.kind !== 'url';
                        const isDefault = isBrowser && place.store.kind === 'casa' && isBrowserDefault(entry, browserDefault);
                        const detail = isShownNow ? 'Shown now · choose it to load it again' : entry.updated ? `Saved ${new Date(entry.updated).toLocaleString()}` : undefined;

                        return (
                            <Box key={key} data-testid={`dashboard-${entry.name}`}>
                                <SettingsRow
                                    icon="table-cells-large"
                                    title={entry.name}
                                    detail={isDefault ? `Opens in this browser${detail ? ` · ${detail}` : ''}` : detail}
                                    isCurrent={isShownNow}
                                    onClick={() => void choose(target)}
                                    end={
                                        loading === key ? (
                                            <Spinner size="sm" />
                                        ) : (
                                            <IconButton
                                                aria-label={`More for ${entry.name}`}
                                                aria-expanded={expanded === key}
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => setExpanded(expanded === key ? undefined : key)}
                                            >
                                                <IconGlyph name="ellipsis" size={16} color="#a1a1aa" />
                                            </IconButton>
                                        )
                                    }
                                />
                                {expanded === key ? (
                                    <HStack gap="2" px="4" pb="3" ps="14" flexWrap="wrap">
                                        {isBrowser && place.store.kind === 'casa' && !isDefault ? (
                                            <Button size="xs" variant="outline" onClick={() => void setBrowserDefault(shell, entry.name).then(
                                                () => {
                                                    setExpanded(undefined);
                                                    toaster.create({ description: `"${entry.name}" opens in this browser at start.`, type: 'success' });
                                                    refresh();
                                                },
                                                (caught: unknown) => setError(messageOf(caught)),
                                            )}>
                                                Open at start
                                            </Button>
                                        ) : null}
                                        <Button size="xs" variant="outline" onClick={() => setDialog({ kind: 'copy', target })}>
                                            Copy to…
                                        </Button>
                                        {isChangeable ? (
                                            <Button size="xs" variant="outline" onClick={() => setDialog({ kind: 'rename', target })}>
                                                Rename
                                            </Button>
                                        ) : null}
                                        {isChangeable ? (
                                            <Button size="xs" variant="outline" colorPalette="red" onClick={() => setDialog({ kind: 'delete', target })}>
                                                Delete
                                            </Button>
                                        ) : null}
                                    </HStack>
                                ) : null}
                            </Box>
                        );
                    })}
                </SettingsGroup>
            ))}
            {error ? <ChromeError text={error} /> : null}
            {newKind ? (
                <SettingsGroup title="Add" note={`New dashboards are kept ${WHERE_NEW[newKind]}, where the others are.`}>
                    <SettingsRow icon="plus" title="New dashboard" onClick={() => setDialog({ kind: 'new' })} data-testid="new-dashboard" />
                    <SettingsRow icon="file-import" title="Import a file" detail="A dashboard file from this device" onClick={() => fileInput.current?.click()} />
                    <SettingsRow
                        icon="house"
                        title="Try the demo"
                        detail="A simulated home, no devices needed"
                        onClick={() => (isFirstStart ? void tryDemo(fitting) : setDialog({ kind: 'demo' }))}
                        end={loading === 'demo' ? <Spinner size="sm" /> : undefined}
                    />
                </SettingsGroup>
            ) : null}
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

            {dialog?.kind === 'new' && newKind ? (
                <ChromeDialog title="New dashboard" onClose={() => setDialog(undefined)} focusesField={false}>
                    <NewDashboardForm
                        shell={shell}
                        store={newKind}
                        onCreated={(dashboard) => {
                            setDialog(undefined);
                            show(dashboard);
                        }}
                    />
                </ChromeDialog>
            ) : null}
            {dialog?.kind === 'demo' ? (
                <ChromeDialog title="Try the demo" onClose={() => setDialog(undefined)} focusesField={false}>
                    <SettingsGroup note="A copy is kept with your dashboards. Its devices are made up: nothing in your home is touched.">
                        {([fitting, fitting === 'phone' ? 'tablet' : 'phone'] as const).map((version) => (
                            <SettingsRow key={version} title={DEMO_VERSIONS[version].title} detail={DEMO_VERSIONS[version].detail} onClick={() => void tryDemo(version)} />
                        ))}
                    </SettingsGroup>
                </ChromeDialog>
            ) : null}
            {dialog?.kind === 'import' && newKind ? (
                <NameDialog
                    title="Import a file"
                    initial={dialog.suggested}
                    action="Import"
                    onClose={() => setDialog(undefined)}
                    onDone={async (name) => {
                        try {
                            const dashboard = await keepNewDashboard(shell, dialog.text, newKind, name);
                            setDialog(undefined);
                            show(dashboard);

                            return undefined;
                        } catch (caught) {
                            return messageOf(caught);
                        }
                    }}
                />
            ) : null}
            {dialog?.kind === 'copy' ? (
                <NameDialog
                    title={`Copy "${dialog.target.entry.name}"`}
                    initial={dialog.target.kind === 'url' ? suggestedName(new URL(dialog.target.entry.name).pathname) : dialog.target.entry.name}
                    stores={writable.filter((store) => store.kind !== dialog.target.kind)}
                    action="Copy"
                    onClose={() => setDialog(undefined)}
                    onDone={async (name, to) => {
                        try {
                            const copied = await copyToStore(shell, { kind: dialog.target.kind, name: dialog.target.entry.name }, { kind: to, name });
                            if (!copied) {
                                return `There is a dashboard called "${name}" there already: choose another name.`;
                            }

                            setDialog(undefined);
                            toaster.create({ description: `Copied to "${name}" ${WHERE_NEW[to]}.`, type: 'success' });
                            refresh();

                            return undefined;
                        } catch (caught) {
                            return messageOf(caught);
                        }
                    }}
                />
            ) : null}
            {dialog?.kind === 'rename' && dialog.target.kind !== 'url' ? (
                <NameDialog
                    title={`Rename "${dialog.target.entry.name}"`}
                    initial={dialog.target.entry.name}
                    action="Rename"
                    onClose={() => setDialog(undefined)}
                    onDone={async (name) => {
                        const target = dialog.target;

                        if (target.kind === 'url') {
                            return undefined;
                        }

                        try {
                            const problem = await renameInStore(shell, target.kind, target.entry.name, name);
                            if (problem) {
                                return problem;
                            }
                        } catch (caught) {
                            return messageOf(caught);
                        }

                        setDialog(undefined);
                        refresh();

                        return undefined;
                    }}
                />
            ) : null}
            {dialog?.kind === 'delete' && dialog.target.kind !== 'url' ? (
                <ConfirmDialog
                    title={`Delete "${dialog.target.entry.name}"?`}
                    message={
                        isShown(source, dialog.target.kind, dialog.target.entry.name, urlOf)
                            ? dialog.target.kind === 'casa' || dialog.target.kind === 'cloud'
                                // Deletes on the hub and in Tilez Cloud reach the devices (hub-usability.md HB-7, QHB-2).
                                ? `It is shown now: this device then says it was deleted, and offers the other dashboards ${dialog.target.kind === 'cloud' ? 'in your home' : 'on the hub'}, as the others showing it do. There is no undo.`
                                : 'It is shown now, and stays on the screen until you choose another; saving it in edit mode keeps it again. There is no undo.'
                            : `It is removed ${FROM_PLACE[dialog.target.kind]}. There is no undo.`
                    }
                    confirm="Delete"
                    cancel="Keep it"
                    onConfirm={() => {
                        const target = dialog.target;

                        setDialog(undefined);

                        if (target.kind === 'url') {
                            return;
                        }

                        void deleteFromStore(shell, target.kind, target.entry.name).then(
                            (problem) => {
                                if (problem) {
                                    setError(problem);
                                }

                                refresh();
                            },
                            (caught: unknown) => setError(messageOf(caught)),
                        );
                    }}
                    onCancel={() => setDialog(undefined)}
                />
            ) : null}
        </Stack>
    );
}

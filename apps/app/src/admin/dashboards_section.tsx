import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Field, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { SCHEMA_VERSION } from '@tilez/model';
import {
    deleteServerDashboard,
    duplicateServerDashboard,
    listServerDashboards,
    migrateServerDashboard,
    renameServerDashboard,
    type ChangeResult,
    type ServerDashboard,
    type ServerLink,
} from '../data/casa_server.ts';
import { followRename, readSource } from '../data/dashboard.ts';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { navigate } from '../ui/route.ts';
import { dashboardSlug } from '../data/tab_dashboard.ts';
import { PanelEmpty, PanelList, PanelRow, MenuSection, RowMenu, Since, type RowAction } from '../ui/menu_page.tsx';
import { dashboardRoute } from './admin_routes.ts';
import { useJoinedClients } from './joined_clients.ts';
import { shownOnText } from './presence_words.ts';

// The dashboards a Tilez Hub keeps, on its admin page (docs/specs/server-admin.md A-4, A-5, A-12;
// duplicate: docs/specs/casa-server.md CS-7): each opens its JSON (A-7) on a page of its own, and
// is renamed, duplicated, migrated or deleted from its menu.

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

function refusal(result: Exclude<ChangeResult, { ok: true }>, doing: string) : string {
    switch (result.why) {
        case 'missing':
            return `Not ${doing}: it is not on the hub any more.`;

        case 'taken':
            return `Not ${doing}: that name is taken.`;

        case 'changed':
            return `Not ${doing}: it was changed meanwhile. Reload the page and try again.`;
    }
}

/** A new name for a dashboard: to rename it, or for its copy (casa-server CS-7). */
function NameDialog({ entry, doing, onDone, onClose }: { entry: ServerDashboard; doing: 'Rename' | 'Duplicate'; onDone: (to: string) => Promise<string | undefined>; onClose: () => void }) : ReactNode {
    const [to, setTo] = useState(doing === 'Rename' ? entry.name : `${entry.name} copy`);
    const [problem, setProblem] = useState<string | undefined>();
    const [busy, setBusy] = useState(false);

    const submit = async () : Promise<void> => {
        setBusy(true);
        setProblem(await onDone(to.trim()));
        setBusy(false);
    };

    return (
        <ChromeDialog
            title={`${doing} "${entry.name}"`}
            onClose={onClose}
            size="sm"
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" loading={busy} disabled={to.trim() === '' || to.trim() === entry.name} onClick={() => void submit()}>
                        {doing}
                    </Button>
                </>
            }
        >
            <Stack gap="3">
                <Field.Root>
                    <Field.Label>{doing === 'Rename' ? 'New name' : "The copy's name"}</Field.Label>
                    <Input value={to} aria-label={doing === 'Rename' ? 'New name' : "The copy's name"} autoFocus onChange={(event) => setTo(event.target.value)} />
                    <Field.HelperText>Letters, digits, spaces, ".", "_" and "-".</Field.HelperText>
                </Field.Root>
                {/* A rename reaches the devices (hub-usability.md HB-6, HB-12). */}
                {doing === 'Rename' ? <Text color="fg.muted" fontSize="sm">Browsers and apps showing it go on showing it, under its new name.</Text> : null}
                {problem ? <ChromeError text={problem} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** A dashboard in an older format than this page writes, which Update its format brings up to date (A-12; hub-usability.md HB-27). */
const isOlder = (entry: ServerDashboard) : boolean => typeof entry.schemaVersion === 'number' && entry.schemaVersion < SCHEMA_VERSION;

/** The dashboard's format, where it is not the one this page writes. */
function FormatBadge({ version }: { version: number | null | undefined }) : ReactNode {
    if (version === undefined || version === SCHEMA_VERSION) {
        return null;
    }
    if (version === null) {
        return <Badge colorPalette="red">Can't be read</Badge>;
    }

    return version < SCHEMA_VERSION ? <Badge colorPalette="orange">Made by an older Tilez</Badge> : <Badge colorPalette="red">Made by a newer Tilez</Badge>;
}

/**
 * `hasBridge`: the server offers its bridge, where this browser keeps its storage, and so which
 * dashboard it shows. tilez-cloud has none (casa-server CS-25), and asking it only fails.
 */
export function DashboardsSection({ shell, link, hasBridge }: { shell: Bridge; link: ServerLink; hasBridge: boolean }) : ReactNode {
    const [dashboards, setDashboards] = useState<ServerDashboard[] | undefined>();
    const [shownHere, setShownHere] = useState<string | undefined>();
    const [error, setError] = useState<string | undefined>();
    const [naming, setNaming] = useState<{ entry: ServerDashboard; doing: 'Rename' | 'Duplicate' } | undefined>();
    const [deleting, setDeleting] = useState<ServerDashboard | undefined>();
    const [migrating, setMigrating] = useState<ServerDashboard | undefined>();
    // Which browsers and apps show each (hub-usability.md HB-12, HB-18); nothing is said where they cannot be read.
    const clients = useJoinedClients(shell, link).listed?.clients ?? [];
    const shownOn = (name: string) : string | null => {
        const text = shownOnText(clients, name);

        return text === undefined ? null : ` · ${text}`;
    };

    const load = async () : Promise<void> => {
        try {
            setDashboards(await listServerDashboards(shell, link));
            const source = hasBridge ? await readSource(shell) : undefined;
            setShownHere(source?.kind === 'casa' ? source.name : undefined);
        } catch (caught) {
            setError(messageOf(caught));
            setDashboards((previous) => previous ?? []);
        }
    };

    useEffect(() => {
        void load();
        // Loaded once; the actions load it again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const rename = async (entry: ServerDashboard, to: string) : Promise<string | undefined> => {
        try {
            const result = await renameServerDashboard(shell, link, entry.name, to, entry.version);
            if (!result.ok) {
                return refusal(result, 'renamed');
            }

            if (hasBridge) {
                await followRename(shell, 'casa', entry.name, to);
            }
            setNaming(undefined);
            await load();

            return undefined;
        } catch (caught) {
            return messageOf(caught);
        }
    };

    const duplicate = async (entry: ServerDashboard, to: string) : Promise<string | undefined> => {
        try {
            const result = await duplicateServerDashboard(shell, link, entry.name, to, entry.version);
            if (!result.ok) {
                return refusal(result, 'duplicated');
            }

            setNaming(undefined);
            await load();

            return undefined;
        } catch (caught) {
            return messageOf(caught);
        }
    };

    const remove = async (entry: ServerDashboard) : Promise<void> => {
        setDeleting(undefined);
        try {
            const result = await deleteServerDashboard(shell, link, entry.name, entry.version);
            setError(result.ok ? undefined : refusal(result, 'deleted'));
        } catch (caught) {
            setError(messageOf(caught));
        }
        await load();
    };

    const migrate = async (entry: ServerDashboard) : Promise<void> => {
        setMigrating(undefined);
        try {
            const result = await migrateServerDashboard(shell, link, entry.name, entry.version);
            setError(result.ok ? undefined : refusal(result, 'updated'));
        } catch (caught) {
            setError(messageOf(caught));
        }
        await load();
    };

    // Rename and Duplicate, then the advanced ones (hub-usability.md HB-12), then Delete, last and red.
    const actionsOf = (entry: ServerDashboard) : RowAction[] => [
        { label: 'Rename', icon: 'pen', onSelect: () => setNaming({ entry, doing: 'Rename' }) },
        { label: 'Duplicate', icon: 'copy', onSelect: () => setNaming({ entry, doing: 'Duplicate' }) },
        { label: 'Edit as JSON', icon: 'brackets-curly', onSelect: () => navigate(dashboardRoute(entry.name)) },
        ...(isOlder(entry) ? [{ label: 'Update its format', icon: 'wand-magic-sparkles', onSelect: () => setMigrating(entry) }] : []),
        { label: 'Delete', icon: 'trash-can', onSelect: () => setDeleting(entry), isDanger: true },
    ];

    return (
        <MenuSection title="Dashboards" description="The dashboards on this hub, which the browsers and apps that joined it show and edit.">
            {error ? <ChromeError text={error} /> : null}
            <PanelList isLoading={dashboards === undefined} empty={<PanelEmpty icon="grid-2" title="No dashboards yet" text="Make one in a browser or the Tilez app: it's kept here when you save it." />}>
                {dashboards?.map((entry) => (
                    <PanelRow
                        key={entry.name}
                        icon="grid-2"
                        title={entry.name}
                        badges={
                            <>
                                {entry.name === shownHere ? <Badge colorPalette="tilez">Opens in this browser</Badge> : null}
                                <FormatBadge version={entry.schemaVersion} />
                            </>
                        }
                        detail={
                            <>
                                Changed <Since iso={entry.updated} />
                                {shownOn(entry.name)}
                            </>
                        }
                        actions={
                            <>
                                {/* In a browser, the dashboard itself, in a tab of its own (HB-12). */}
                                {link.kind === 'page' ? (
                                    <Button asChild size="sm" variant="outline">
                                        <a href={`/dash/${dashboardSlug(entry.name)}`} target="_blank" rel="noreferrer">
                                            <IconGlyph name="arrow-up-right-from-square" size={14} color="#d4d4d8" />
                                            Open
                                        </a>
                                    </Button>
                                ) : null}
                                <RowMenu label={`More for ${entry.name}`} actions={actionsOf(entry)} />
                            </>
                        }
                        data-dashboard={entry.name}
                    />
                ))}
            </PanelList>
            {naming ? (
                <NameDialog
                    entry={naming.entry}
                    doing={naming.doing}
                    onDone={(to) => (naming.doing === 'Rename' ? rename(naming.entry, to) : duplicate(naming.entry, to))}
                    onClose={() => setNaming(undefined)}
                />
            ) : null}
            {migrating ? (
                <ConfirmDialog
                    title={`Update the format of "${migrating.name}"?`}
                    message={`It will look the same. Older versions of Tilez can't open it afterwards, so update the hub and every app that shows it first.`}
                    confirm="Update"
                    cancel="Not now"
                    onConfirm={() => void migrate(migrating)}
                    onCancel={() => setMigrating(undefined)}
                />
            ) : null}
            {deleting ? (
                <ConfirmDialog
                    title={`Delete "${deleting.name}"?`}
                    message={
                        deleting.name === shownHere
                            ? 'It is deleted from the hub. This browser and the others showing it say so, and offer the hub\'s other dashboards. There is no undo.'
                            : 'It is deleted from the hub. Browsers and apps showing it say so, and offer the hub\'s other dashboards. There is no undo.'
                    }
                    confirm="Delete"
                    cancel="Keep it"
                    onConfirm={() => void remove(deleting)}
                    onCancel={() => setDeleting(undefined)}
                />
            ) : null}
        </MenuSection>
    );
}

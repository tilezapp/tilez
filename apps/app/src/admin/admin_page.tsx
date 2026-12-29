import { useEffect, useState, type ReactNode } from 'react';
import { Box, Button, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { bridge } from '../bridge/native_bridge.ts';
import { adminSignOut, isServerPage, readAdminState, readHubUpdates, readServerInfo, readSession, serverLink, type AdminState, type ServerInfo, type ServerLink, type ServerSession } from '../data/casa_server.ts';
import { CardPage, ChromeError, ChromeNote, ChromePage } from '../ui/chrome_page.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { navigate } from '../ui/route.ts';
import { MenuPage, type MenuLink } from '../ui/menu_page.tsx';
import { AdminPasswordDialog, AdminPasswordWarning, type PasswordChange } from './admin_password_section.tsx';
import { ADMIN_SECTION_MOVED, adminTarget, type AdminSectionPath } from './admin_routes.ts';
import { DashboardJsonPage } from './dashboard_json_page.tsx';
import { DashboardsSection } from './dashboards_section.tsx';
import { DevicesSection } from './devices_section.tsx';
import { LoggingSection } from './logging_section.tsx';
import { OverviewSection } from './overview_section.tsx';
import { SettingsSection } from './settings_section.tsx';

// The Tilez Hub's admin page (docs/specs/server-admin.md): a side menu of its sections (§3.5),
// each at a route of its own (admin_routes.ts): the dashboards (A-4, A-5, A-12), the devices (A-6),
// how they pair (hub-pairing.md HP-8), the admin password (HP-1 to HP-5); /admin goes to the first. A
// dashboard's JSON (A-7 to A-11) is a page of its own. Only in a browser, opened by the server's
// address: a native shell does not show it (the owner, 2026-10-16). On a hub with an admin password,
// for a browser signed in with it (HP-3); without one, every section says so (HP-4). Not for readers
// (casa-server QCS-2).

interface Section {
    path: AdminSectionPath;
    label: string;
    icon: string;
    /** Shown always, unless this says not. */
    isShown?: (offers: string[]) => boolean;
    render: (context: { shell: Bridge; link: ServerLink; info: ServerInfo | undefined; offers: string[]; admin: AdminState | undefined; onPasswordChange: (change: PasswordChange) => void; onUpdateReady: (isReady: boolean) => void }) => ReactNode;
}

// A hub's sections by goal (hub-usability.md HB-10): Overview, Dashboards, Browsers and apps, Data
// logging, Settings.
const SECTIONS: Section[] = [
    {
        // The hub at a glance (HB-11).
        path: 'overview',
        label: 'Overview',
        icon: 'house',
        render: ({ shell, link, info, admin, offers, onPasswordChange }) => <OverviewSection shell={shell} link={link} info={info} admin={admin} logs={offers.includes('logging')} onSetPassword={() => onPasswordChange('set')} />,
    },
    {
        path: 'dashboards',
        label: 'Dashboards',
        icon: 'grid-2',
        render: ({ shell, link, offers }) => <DashboardsSection shell={shell} link={link} hasBridge={offers.includes('bridge')} />,
    },
    {
        path: 'devices',
        label: 'Browsers and apps',
        icon: 'laptop-mobile',
        render: ({ shell, link }) => <DevicesSection shell={shell} link={link} />,
    },
    {
        // What the hub logs (data-logging.md DL-8), and what for (HB-24: not "History", the owner, 2026-12-16).
        path: 'logging',
        label: 'Data logging',
        icon: 'chart-line',
        isShown: (offers) => offers.includes('logging'),
        render: ({ shell, link }) => <LoggingSection shell={shell} link={link} />,
    },
    {
        // The hub, how a new one gets in (HP-8, HB-28), its updates (HU-9) and its admin password (HB-15).
        path: 'settings',
        label: 'Settings',
        icon: 'gear',
        render: ({ shell, link, info, admin, onPasswordChange, onUpdateReady }) => <SettingsSection shell={shell} link={link} info={info} admin={admin} onPasswordChange={onPasswordChange} onUpdateReady={onUpdateReady} />,
    },
];

/**
 * Who is using the page, at the bottom of the menu: this browser, with "Sign out" where it signed in
 * with the hub's admin password (HP-3).
 */
function WhoIsHere({ shell, link, session, admin }: { shell: Bridge; link: ServerLink; session: ServerSession; admin: AdminState | undefined }) : ReactNode {
    const [error, setError] = useState<string | undefined>();
    const isAdmin = admin?.hasPassword === true && admin.signedIn;
    const name = session.client?.name ?? 'This browser';

    // Out of the admin page, still paired: to the dashboards.
    const leave = async () : Promise<void> => {
        try {
            await adminSignOut(shell, link);
            location.replace('/');
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        }
    };

    return (
        <Stack gap="2">
            <Box minW="0">
                <Text fontSize="sm" fontWeight="medium" truncate title={name}>
                    {name}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                    {isAdmin ? 'Signed in as the admin' : 'Joined this hub'}
                </Text>
            </Box>
            {isAdmin ? (
                <Button size="xs" variant="outline" alignSelf="flex-start" onClick={() => void leave()}>
                    <IconGlyph name="right-from-bracket" size={12} color="#d4d4d8" />
                    Sign out
                </Button>
            ) : null}
            {error ? <ChromeError text={error} /> : null}
        </Stack>
    );
}

/** A page with one thing to say, in the middle: who the admin page is for, how to get in. */
function AdminNotice({ title, children }: { title: string; children: ReactNode }) : ReactNode {
    return (
        <CardPage title={title} note={location.host}>
            {children}
        </CardPage>
    );
}

/** The admin page for a browser that is not let in: it is for the browsers paired with the hub. */
function NotAllowed() : ReactNode {
    return (
        <AdminNotice title="Tilez Hub admin">
            <Text textAlign="center">Add this browser to the hub to open this page.</Text>
            <Button asChild colorPalette="tilez">
                <a href="/pair?next=/admin">Add this browser</a>
            </Button>
        </AdminNotice>
    );
}

export function AdminPage({ route }: { route: string }) : ReactNode {
    const [link, setLink] = useState<ServerLink | undefined | null>(null);
    const [session, setSession] = useState<ServerSession | undefined>();
    const [info, setInfo] = useState<ServerInfo>();
    const [admin, setAdmin] = useState<AdminState | undefined>();
    /** A hub's update ready to install, for the menu's mark (HU-9). */
    const [hasUpdate, setHasUpdate] = useState(false);
    const [passwordChange, setPasswordChange] = useState<PasswordChange | undefined>();
    const offers = info?.offers ?? [];
    const target = adminTarget(route);
    const shown = session ? SECTIONS.filter((section) => section.isShown?.(offers) ?? true) : [];
    // A route of a section that moved (Settings took in pairing, updates and the password) leads to where it is now.
    const wanted = 'section' in target && target.section !== undefined ? (ADMIN_SECTION_MOVED[target.section] ?? target.section) : undefined;
    const section = 'section' in target ? (shown.find((candidate) => candidate.path === wanted) ?? shown[0]) : undefined;
    const isRedirect = section !== undefined && 'section' in target && target.section !== section.path;

    useEffect(() => {
        if (bridge && isServerPage()) {
            const shell = bridge;
            void serverLink(shell).then(async (found) => {
                if (found) {
                    // A server before roles answers without a role: as an admin, as before. Both
                    // at once: the sections shown depend on both, and a route to one not shown
                    // yet would be sent to the first.
                    const [foundSession, foundInfo] = await Promise.all([
                        readSession(shell, found).catch(() : ServerSession => ({ paired: true })),
                        readServerInfo(shell, found).catch(() => undefined),
                    ]);
                    setSession(foundSession);
                    setInfo(foundInfo);
                    // The admin password (HP-3); a hub from before it has none.
                    if (foundSession.paired) {
                        const foundAdmin = await readAdminState(shell, found).catch(() => undefined);

                        setAdmin(foundAdmin);

                        if (foundAdmin?.signedIn) {
                            void readHubUpdates(shell, found).then((updates) => setHasUpdate(updates.ready !== undefined), () => undefined);
                        }
                    }
                }
                setLink(found);
            });
        } else {
            setLink(undefined);
        }
    }, []);

    // /admin, or a section this server does not have: the first section, in place of this entry.
    useEffect(() => {
        if (isRedirect) {
            navigate(`/admin/${section.path}`, { replace: true });
        }
    }, [isRedirect, section]);

    if (link === null || (link && !session)) {
        return null;
    }
    if (!bridge || !link) {
        return (
            <ChromePage title="Tilez Hub">
                <ChromeNote status="info" text="The Tilez Hub's admin page opens in a browser: its address followed by /admin." />
            </ChromePage>
        );
    }

    // Not let in: who the page is for, and how to get in, instead of a failure under each list.
    if (session?.paired === false) {
        return <NotAllowed />;
    }

    // Readers have no admin page (casa-server QCS-2): no dashboard's JSON, with its credentials, on screen.
    if (session?.client?.role === 'reader') {
        return (
            <AdminNotice title="Tilez Hub admin">
                <Text textAlign="center">This browser can show dashboards, but not manage the hub. The hub's admin can change that.</Text>
                <WhoIsHere shell={bridge} link={link} session={session} admin={admin} />
            </AdminNotice>
        );
    }

    // A hub with an admin password, and a browser not signed in with it (HP-3).
    if (admin?.hasPassword && !admin.signedIn) {
        return (
            <AdminNotice title="Tilez Hub admin">
                <Text textAlign="center">This page is for the admin of this Tilez Hub. Sign in with its admin password.</Text>
                <Button asChild colorPalette="tilez">
                    <a href={`/signin?next=${encodeURIComponent(location.pathname)}`}>Sign in</a>
                </Button>
            </AdminNotice>
        );
    }

    const passwordDialog = passwordChange ? (
        <AdminPasswordDialog
            shell={bridge}
            link={link}
            change={passwordChange}
            onClose={() => setPasswordChange(undefined)}
            onDone={() => {
                setPasswordChange(undefined);
                void readAdminState(bridge!, link).then(setAdmin, () => undefined);
            }}
        />
    ) : null;
    const warning = admin && !admin.hasPassword ? <AdminPasswordWarning onSet={() => setPasswordChange('set')} /> : null;

    if ('dashboard' in target) {
        return <DashboardJsonPage key={target.dashboard} shell={bridge} link={link} name={target.dashboard} />;
    }
    if (!section || !session) {
        return null;
    }

    return (
        <MenuPage
            brand={{ title: 'Tilez Hub', subtitle: location.host }}
            links={shown.map((shownSection) : MenuLink => ({ key: shownSection.path, route: `/admin/${shownSection.path}`, label: shownSection.label, icon: shownSection.icon, ...(shownSection.path === 'overview' && hasUpdate ? { mark: '1' } : {}) }))}
            current={section.path}
            footer={<WhoIsHere shell={bridge} link={link} session={session} admin={admin} />}
        >
            {warning}
            {section.render({ shell: bridge, link, info, offers, admin, onPasswordChange: setPasswordChange, onUpdateReady: setHasUpdate })}
            {passwordDialog}
        </MenuPage>
    );
}

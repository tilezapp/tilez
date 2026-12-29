import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Link, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { allowDisplay, listServerDashboards, makePairingCode, setDisplayDashboard, unpairClient, type DisplayRequest, type HubPairing, type JoinedDisplay, type PairedClient, type ServerDashboard, type ServerLink } from '../data/casa_server.ts';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { SectionButton, PanelEmpty, PanelList, PanelRow, MenuSection, RowMenu, Since } from '../ui/menu_page.tsx';
import { QrCode } from '../ui/qr_code.tsx';
import { hubAddressOf, isThisComputerOnly } from './hub_address.ts';
import { useJoinedClients } from './joined_clients.ts';
import { shownPin } from './pairing_section.tsx';
import { showingText } from './presence_words.ts';

// The browsers and apps that joined a Tilez Hub, on its admin page (docs/specs/server-admin.md A-6;
// hub-usability.md HB-13, HB-26, "Browsers and apps", not devices): each with whether it is online
// and what it shows (HB-18), else when it was last seen; remove one, and add another, as the hub lets
// them join (hub-pairing.md HP-8). How they join is set apart (pairing_section.tsx; the owner,
// 2026-11-13). Every one that joined may do everything: a hub has no roles (HP-1).

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/**
 * Add a browser or app (hub-usability.md HB-16): the hub's address as a link and a QR code that a
 * camera opens, then what the hub asks for (HP-8): nothing when it is open, its PIN, or a one-time
 * code, made as the dialog opens. A one-time code works in every mode: "A one-time code" makes one
 * for a visitor who should not learn the PIN.
 */
function AddDialog({ shell, link, pairing, onClose }: { shell: Bridge; link: ServerLink; pairing: HubPairing | undefined; onClose: () => void }) : ReactNode {
    const mode = pairing?.mode ?? 'code';
    const address = hubAddressOf(link, location.origin);
    const [code, setCode] = useState<{ code: string; expires: string } | undefined>();
    const [error, setError] = useState<string | undefined>();
    const [isMaking, setMaking] = useState(false);

    const make = async () : Promise<void> => {
        setCode(undefined);
        setError(undefined);
        setMaking(true);

        try {
            setCode(await makePairingCode(shell, link));
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setMaking(false);
        }
    };

    useEffect(() => {
        if (mode === 'code') {
            void make();
        }
        // Once, as the dialog opens; "Another code" makes the next.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <ChromeDialog
            title="Add a browser or app"
            onClose={onClose}
            size="sm"
            footer={
                <>
                    {mode === 'open' ? null : (
                        <Button variant="outline" onClick={() => void make()}>
                            {mode === 'pin' && !code ? 'Make a one-time code' : 'Another code'}
                        </Button>
                    )}
                    <Button colorPalette="tilez" onClick={onClose}>
                        Done
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <Text>On a tablet or a phone, open this address in its browser, or point its camera at the code.</Text>
                <Stack alignItems="center" gap="2">
                    <QrCode value={`${address}/`} testId="hub-address-qr" />
                    <Link href={`${address}/`} target="_blank" rel="noreferrer" fontFamily="mono" color="tilez.fg" data-hub-address>
                        {address}
                    </Link>
                </Stack>
                {isThisComputerOnly(address) ? <ChromeNote status="warning" text="This address works on this computer only: on a tablet or a phone, use this computer's address on your home network." /> : null}
                {mode === 'open' ? <Text>It joins without a code.</Text> : <Text>Then type this {code ? 'code' : mode === 'pin' ? 'PIN' : 'code'} there.</Text>}
                {error ? <ChromeError text={error} /> : null}
                {mode === 'open' ? null : (
                    <Stack alignItems="center" gap="1" py="4" bg="bg.muted" borderRadius="lg">
                        {code ? (
                            <>
                                <Text fontFamily="mono" fontSize="4xl" fontWeight="bold" letterSpacing="widest" data-pairing-code>
                                    {code.code}
                                </Text>
                                <Text color="fg.muted" fontSize="sm">
                                    Works once, until {new Date(code.expires).toLocaleTimeString()}
                                </Text>
                            </>
                        ) : mode === 'pin' && pairing?.pin ? (
                            <>
                                <Text fontFamily="mono" fontSize="4xl" fontWeight="bold" letterSpacing="widest" data-pairing-pin>
                                    {shownPin(pairing.pin)}
                                </Text>
                                <Text color="fg.muted" fontSize="sm">
                                    The hub's PIN, for every browser and app
                                </Text>
                            </>
                        ) : isMaking ? (
                            <Spinner />
                        ) : null}
                    </Stack>
                )}
                <Text color="fg.muted" fontSize="sm">
                    In the Tilez app: Settings → Dashboard storage → A Tilez Hub. It finds this hub by itself.
                </Text>
            </Stack>
        </ChromeDialog>
    );
}

/** Online: what it shows; else when it was last seen (HB-13). A hub from before HB-18 says neither. */
function ClientDetail({ client }: { client: PairedClient }) : ReactNode {
    const showing = showingText(client);

    if (showing !== undefined) {
        return (
            <>
                {showing} · joined <Since iso={client.paired} />
            </>
        );
    }

    if (client.online === false) {
        return (
            <>
                Last seen <Since iso={client.lastSeen} /> · joined <Since iso={client.paired} />
            </>
        );
    }

    return (
        <>
            Joined <Since iso={client.paired} /> · last seen <Since iso={client.lastSeen} />
        </>
    );
}

/** A display's line (displays.md DY-14): the dashboard it shows, its board and firmware. */
function DisplayDetail({ display, dashboards }: { display: JoinedDisplay | undefined; dashboards: readonly ServerDashboard[] | undefined }) : ReactNode {
    const shown = display?.dashboard === undefined ? undefined : dashboards?.find((dashboard) => dashboard.id === display.dashboard);
    const showing = display?.dashboard === undefined ? 'No dashboard chosen yet' : shown ? `Shows ${shown.name}` : 'Its dashboard is gone: choose another';
    const board = display?.board === undefined ? '' : ` · ${display.board.toUpperCase()}`;
    const firmware = display?.firmware === undefined ? '' : ` · firmware ${display.firmware}`;

    return `${showing}${board}${firmware}`;
}

/** A display that asks to join (DY-12): the code it shows, to check, and Allow. */
function RequestRow({ request, onAllow }: { request: DisplayRequest; onAllow: () => Promise<void> }) : ReactNode {
    const [isAllowing, setAllowing] = useState(false);

    return (
        <PanelRow
            icon="display"
            title="A display asks to join"
            badges={<Badge colorPalette="orange">{request.code}</Badge>}
            detail={
                <>
                    It shows this code · {request.board.toUpperCase()} · firmware {request.firmware} · asked <Since iso={request.since} />
                </>
            }
            actions={
                <Button
                    size="sm"
                    colorPalette="tilez"
                    loading={isAllowing}
                    onClick={() => {
                        setAllowing(true);
                        void onAllow().finally(() => setAllowing(false));
                    }}
                >
                    Allow
                </Button>
            }
            data-display-request={request.code}
        />
    );
}

/** Change dashboard (DY-13): the hub's dashboards, and none; the display shows the one chosen. */
function DashboardChoice({ display, dashboards, onChoose, onClose }: { display: PairedClient; dashboards: readonly ServerDashboard[] | undefined; onChoose: (dashboard: string | undefined) => Promise<void>; onClose: () => void }) : ReactNode {
    const [isChoosing, setChoosing] = useState(false);
    const choose = (dashboard: string | undefined) : void => {
        setChoosing(true);
        void onChoose(dashboard).finally(() => setChoosing(false));
    };

    return (
        <ChromeDialog title={`Dashboard for "${display.name}"`} onClose={onClose}>
            <Stack gap="3">
                <Text color="fg.muted">The display shows the dashboard chosen here, and changes with it.</Text>
                {dashboards === undefined ? <Spinner /> : null}
                {dashboards?.filter((dashboard) => dashboard.id !== undefined).map((dashboard) => (
                    <Button key={dashboard.id} variant="outline" justifyContent="flex-start" disabled={isChoosing} onClick={() => choose(dashboard.id)}>
                        {dashboard.name}
                    </Button>
                ))}
                <Button variant="ghost" justifyContent="flex-start" disabled={isChoosing} onClick={() => choose(undefined)}>
                    No dashboard
                </Button>
            </Stack>
        </ChromeDialog>
    );
}

/** A Tilez Hub's browsers, apps and displays; tilez-cloud keeps none of its own (cloud-accounts AC-26). */
export function DevicesSection({ shell, link }: { shell: Bridge; link: ServerLink }) : ReactNode {
    const { listed, displays, error: readError, isRead, reload } = useJoinedClients(shell, link);
    const [error, setError] = useState<string | undefined>();
    const [unpairing, setUnpairing] = useState<PairedClient | undefined>();
    const [isPairing, setPairing] = useState(false);
    const [choosingFor, setChoosingFor] = useState<PairedClient | undefined>();
    const [dashboards, setDashboards] = useState<readonly ServerDashboard[] | undefined>();
    const hasDisplays = listed?.clients.some((client) => client.kind === 'display') === true;

    // The dashboards' names, for the displays' lines and Change dashboard.
    useEffect(() => {
        if (!hasDisplays && choosingFor === undefined) {
            return;
        }

        listServerDashboards(shell, link).then(setDashboards, (caught: unknown) => setError(messageOf(caught)));
    }, [shell, link, hasDisplays, choosingFor]);

    const act = async (doing: () => Promise<void>) : Promise<void> => {
        try {
            await doing();
            setError(undefined);
        } catch (caught) {
            setError(messageOf(caught));
        }

        await reload();
    };
    const isOpen = listed?.pairing?.mode === 'open';
    const shownError = error ?? readError;

    const unpair = async (client: PairedClient) : Promise<void> => {
        setUnpairing(undefined);

        try {
            await unpairClient(shell, link, client.id);

            // This browser has left the hub; it goes back to joining.
            if (client.id === listed?.self && link.kind === 'page') {
                location.replace(isOpen ? '/' : '/pair');

                return;
            }

            setError(undefined);
        } catch (caught) {
            setError(messageOf(caught));
        }

        await reload();
    };

    const removeText = (client: PairedClient) : string => {
        const own = client.id === listed?.self ? ` This is the ${link.kind === 'page' ? 'browser' : 'app'} you're using.` : '';

        if (client.kind === 'display') {
            return isOpen ? 'It can no longer show this hub\'s dashboards. It can join again by itself.' : 'It can no longer show this hub\'s dashboards. To show them again, it must join again.';
        }

        return isOpen
            ? `It can no longer use this hub, and loses its settings and installed drivers. It can join again by itself.${own}`
            : `It can no longer use this hub, and loses its settings and installed drivers. To use the hub again, it must join again.${own}`;
    };

    return (
        <MenuSection
            title="Browsers and apps"
            description="The browsers, apps and displays that joined this hub. A browser or app may show and edit the hub's dashboards; a display shows the one chosen for it."
            actions={listed ? <SectionButton icon="plus" onClick={() => setPairing(true)}>Add a browser or app</SectionButton> : null}
        >
            {shownError ? <ChromeError text={shownError} /> : null}
            <PanelList isLoading={!isRead} empty={<PanelEmpty icon="laptop-mobile" title="None yet" />}>
                {displays.requests.map((request) => (
                    <RequestRow key={request.code} request={request} onAllow={() => act(() => allowDisplay(shell, link, request.code))} />
                ))}
                {listed?.clients.map((client) => {
                    const isDisplay = client.kind === 'display';
                    const display = displays.byId.get(client.id);
                    const isOnline = isDisplay ? display?.online === true : client.online === true;
                    const actions = [
                        ...(isDisplay ? [{ label: 'Change dashboard', icon: 'table-cells-large', onSelect: () => setChoosingFor(client) }] : []),
                        { label: 'Remove', icon: 'link-slash', onSelect: () => setUnpairing(client), isDanger: true },
                    ];

                    return (
                        <PanelRow
                            key={client.id}
                            icon={isDisplay ? 'display' : client.kind === 'app' ? 'mobile-screen' : 'laptop-mobile'}
                            title={client.name}
                            badges={
                                <>
                                    <Badge variant="outline">{isDisplay ? 'Display' : client.kind === 'app' ? 'App' : 'Browser'}</Badge>
                                    {client.id === listed.self ? <Badge colorPalette="tilez">{link.kind === 'page' ? 'This browser' : 'This app'}</Badge> : null}
                                    {isOnline ? <Badge colorPalette="green">Online</Badge> : null}
                                </>
                            }
                            detail={isDisplay ? <DisplayDetail display={display} dashboards={dashboards} /> : <ClientDetail client={client} />}
                            actions={<RowMenu label={`More for ${client.name}`} actions={actions} />}
                            data-client={client.id}
                        />
                    );
                })}
            </PanelList>
            {choosingFor ? (
                <DashboardChoice
                    display={choosingFor}
                    dashboards={dashboards}
                    onChoose={async (dashboard) => {
                        await act(() => setDisplayDashboard(shell, link, choosingFor.id, dashboard));
                        setChoosingFor(undefined);
                    }}
                    onClose={() => setChoosingFor(undefined)}
                />
            ) : null}
            {isPairing ? <AddDialog shell={shell} link={link} pairing={listed?.pairing} onClose={() => setPairing(false)} /> : null}
            {unpairing ? (
                <ConfirmDialog
                    title={`Remove "${unpairing.name}"?`}
                    message={removeText(unpairing)}
                    confirm="Remove"
                    cancel="Keep it"
                    onConfirm={() => void unpair(unpairing)}
                    onCancel={() => setUnpairing(undefined)}
                />
            ) : null}
        </MenuSection>
    );
}

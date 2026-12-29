import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { changeHubLogging, readHubLogging, testHubInflux, type HubInfluxStatus, type HubInfluxTarget, type HubLogging, type HubLoggingChange, type LoggedConnectionSettings, type LoggedValueStatus, type ServerLink } from '../data/casa_server.ts';
import { connectionAddress } from '../editing/config_form.ts';
import { ChromeError } from '../ui/chrome_page.tsx';
import { MenuSection, PanelEmpty, PanelList, PanelRow, RowMenu, SectionButton, Since } from '../ui/menu_page.tsx';
import { AddConnectionDialog, AddValuesDialog, ConnectionSettingsDialog, driverNameOf, FollowConnectionDialog, InfluxDialog, KeepDialog, PushDialog, RemoveConnectionQuestion, ValueDialog, type ApplyChange } from './logging_dialogs.tsx';

// What a Tilez Hub logs, on its admin page (docs/specs/data-logging.md DL-8, DL-23): how long values
// are kept; each of the logger's connections with its
// values, how each is doing and its last value; and setting all of it up (logging_dialogs.tsx).

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** How often the list is read again while it is shown. */
const READ_EVERY_MS = 10_000;

const STATUS: Readonly<Record<LoggedValueStatus['status'], { label: string; palette: string } | undefined>> = {
    ok: undefined,
    waiting: { label: 'Waiting', palette: 'gray' },
    stale: { label: 'Late', palette: 'orange' },
    failing: { label: 'Failing', palette: 'red' },
    off: { label: 'Off', palette: 'gray' },
    'not a number': { label: 'Not a number', palette: 'gray' },
};

/** A number of days, as years where it is a whole number of them. */
function daysText(days: number) : string {
    if (days >= 365 && days % 365 === 0) {
        return `${days / 365} year${days === 365 ? '' : 's'}`;
    }

    return `${days} day${days === 1 ? '' : 's'}`;
}

/** The title of a part of the section: what data logging is for, and what it logs. */
function PartTitle({ children }: { children: ReactNode }) : ReactNode {
    return (
        <Text as="h3" fontSize="xs" fontWeight="semibold" color="casa.groupTitle" textTransform="uppercase" letterSpacing="wider" px="3" mt="2" mb="-2">
            {children}
        </Text>
    );
}

/** A size on disk, in the units people read. */
export function bytesText(bytes: number) : string {
    if (bytes < 1024 * 1024) {
        return `${Math.max(1, Math.round(bytes / 1024))} kB`;
    }

    return `${(bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}

function detailOf(value: LoggedValueStatus) : ReactNode {
    const parts: ReactNode[] = [];

    if (value.last) {
        parts.push(
            <span key="last">
                {value.last.value.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                {value.unit ? ` ${value.unit}` : ''}, <Since iso={new Date(value.last.at).toISOString()} />
            </span>,
        );
    }

    if (value.status === 'failing' && value.failure) {
        parts.push(<span key="failure">{value.failure}</span>);
    }

    if (value.status === 'not a number') {
        parts.push(<span key="number">Not a number, so it isn't logged. Adjust the value (Change) can turn it into one.</span>);
    }

    if (value.usedBy.length > 0) {
        parts.push(<span key="used">on {value.usedBy.length === 1 ? 'the dashboard' : 'the dashboards'} {value.usedBy.join(', ')}</span>);
    } else if (value.from) {
        parts.push(<span key="from">from the dashboard {value.from.dashboard}</span>);
    }

    return parts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]));
}

/** Whether a connection's driver receives what its device pushes (data-logging.md DL-13). */
const isReceiving = (driver: string) : boolean => Object.hasOwn(BUILT_IN_MANIFESTS, driver) && BUILT_IN_MANIFESTS[driver as keyof typeof BUILT_IN_MANIFESTS].receives === true;

/** A receiving connection's line on the page: its driver, when it last pushed, and the pushes refused (DL-14). */
function pushDetail(connection: LoggedConnectionSettings) : ReactNode {
    const { last, refused } = connection.push ?? {};
    const parts: ReactNode[] = [
        driverNameOf(connection.driver),
        last ? (
            <span key="last">
                last heard from <Since iso={new Date(last.at).toISOString()} />
            </span>
        ) : 'nothing received since the hub started',
    ];

    if (refused) {
        parts.push(`${refused.count} refused: ${refused.last.reason}`);
    }

    return parts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]));
}

/** Where its settings come from (hub-usability.md HB-19, HB-22): the dashboard it follows, or since when it is logging's own. */
function originOf(connection: LoggedConnectionSettings) : string | undefined {
    const dashboard = connection.from?.dashboard;

    if (dashboard === undefined) {
        return undefined;
    }

    if (connection.following) {
        return `follows the dashboard ${dashboard}`;
    }

    if (connection.kept) {
        const since = new Date(connection.kept.since).toLocaleDateString();

        return connection.kept.why === 'deleted' ? `kept by Data logging since ${dashboard} was deleted (${since})` : `kept by Data logging since it was taken out of ${dashboard} (${since})`;
    }

    return `copied from the dashboard ${dashboard}`;
}

function connectionDetail(connection: LoggedConnectionSettings) : string {
    const manifest = Object.hasOwn(BUILT_IN_MANIFESTS, connection.driver) ? BUILT_IN_MANIFESTS[connection.driver as keyof typeof BUILT_IN_MANIFESTS] : undefined;
    const address = manifest ? connectionAddress(manifest.permissions.configHosts, connection.config) : undefined;

    return [driverNameOf(connection.driver), address, originOf(connection)].filter(Boolean).join(' · ');
}

/** An InfluxDB's line on the page: where it is, and how writing to it is doing (DL-20). */
function influxDetail(target: HubInfluxTarget & { status?: HubInfluxStatus }) : ReactNode {
    const where = [`InfluxDB ${target.version}`, target.url, target.version === 2 ? target.bucket : target.database].filter(Boolean).join(' · ');
    const status = target.status;
    const parts: ReactNode[] = [where];

    if (target.off) {
        // The "Disabled" badge says it.
    } else if (status?.error) {
        parts.push(`failing: ${status.error}`);
    } else if (status?.lastWritten !== undefined) {
        parts.push(
            <span key="written">
                last sent <Since iso={new Date(status.lastWritten).toISOString()} />
            </span>,
        );
    }

    if (status && status.waiting > 0) {
        parts.push(`${status.waiting.toLocaleString()} value${status.waiting === 1 ? '' : 's'} waiting`);
    }

    if (status && status.dropped > 0) {
        parts.push(`${status.dropped.toLocaleString()} lost: InfluxDB was out of reach for over a day`);
    }

    return parts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]));
}

type Open =
    | { kind: 'keep' }
    | { kind: 'influx'; id: string | undefined }
    | { kind: 'addConnection' }
    | { kind: 'connection'; id: string }
    | { kind: 'followConnection'; id: string }
    | { kind: 'removeConnection'; id: string }
    | { kind: 'addValues'; id: string }
    | { kind: 'value'; signature: string }
    | { kind: 'push'; id: string };

export function LoggingSection({ shell, link }: { shell: Bridge; link: ServerLink }) : ReactNode {
    const [logging, setLogging] = useState<HubLogging | undefined>();
    const [error, setError] = useState<string | undefined>();
    const [open, setOpen] = useState<Open>();

    useEffect(() => {
        let isShown = true;
        const read = () : void => {
            readHubLogging(shell, link).then(
                (read) => {
                    if (isShown) {
                        setLogging(read);
                        setError(undefined);
                    }
                },
                (caught: unknown) => isShown && setError(messageOf(caught)),
            );
        };

        read();

        const timer = setInterval(read, READ_EVERY_MS);

        return () => {
            isShown = false;
            clearInterval(timer);
        };
    }, [shell, link]);

    const apply: ApplyChange = async (change: HubLoggingChange) => {
        try {
            setLogging(await changeHubLogging(shell, link, change));

            return undefined;
        } catch (caught) {
            return messageOf(caught);
        }
    };

    /** A change made from the list itself: its error shows above the list. */
    const applyHere = (change: HubLoggingChange) : void => {
        void apply(change).then((refused) => setError(refused));
    };

    const close = () : void => setOpen(undefined);
    let dialog: ReactNode = null;

    if (logging && open) {
        const connection = 'id' in open ? logging.connections.find((each) => each.id === open.id) : undefined;
        const value = open.kind === 'value' ? logging.values.find((each) => each.signature === open.signature) : undefined;

        if (open.kind === 'keep') {
            dialog = <KeepDialog keep={logging.keep} apply={apply} onClose={close} />;
        } else if (open.kind === 'influx') {
            dialog = <InfluxDialog target={logging.influx.find((each) => each.id === open.id)} test={(target) => testHubInflux(shell, link, target)} apply={apply} onClose={close} />;
        } else if (open.kind === 'addConnection') {
            dialog = <AddConnectionDialog shell={shell} logging={logging} apply={apply} onClose={close} />;
        } else if (open.kind === 'connection' && connection) {
            dialog = <ConnectionSettingsDialog shell={shell} logging={logging} connection={connection} apply={apply} onClose={close} />;
        } else if (open.kind === 'followConnection' && connection) {
            dialog = <FollowConnectionDialog logging={logging} connection={connection} apply={apply} onClose={close} />;
        } else if (open.kind === 'removeConnection' && connection) {
            dialog = (
                <RemoveConnectionQuestion
                    id={connection.id}
                    values={logging.values.filter((each) => each.connection === connection.id).length}
                    onCancel={close}
                    onRemove={() => {
                        applyHere({ kind: 'removeConnection', id: connection.id });
                        close();
                    }}
                />
            );
        } else if (open.kind === 'push' && connection) {
            dialog = <PushDialog connection={connection} port={logging.pushPort} onClose={close} />;
        } else if (open.kind === 'addValues' && connection) {
            dialog = <AddValuesDialog shell={shell} connection={connection} logging={logging} apply={apply} onClose={close} />;
        } else if (value) {
            dialog = <ValueDialog value={value} apply={apply} onClose={close} />;
        }
    }

    const read = logging?.values.filter((value) => value.status !== 'off' && value.status !== 'not a number').length ?? 0;

    return (
        <MenuSection
            title="Data logging"
            description="The hub logs the values you choose: for the graphs on your dashboards, and to send to external services such as InfluxDB."
            actions={logging ? <SectionButton icon="plus" onClick={() => setOpen({ kind: 'addConnection' })}>Add a connection</SectionButton> : null}
        >
            {error ? <ChromeError text={error} /> : null}
            {logging === undefined && !error ? <PanelList isLoading>{null}</PanelList> : null}
            {/* What it is for, each in a part of its own (hub-usability.md HB-24: the owner, 2026-12-16). */}
            {logging ? <PartTitle>History, for your dashboards' graphs</PartTitle> : null}
            {logging ? (
                <PanelList data-logging-settings="">
                    <PanelRow
                        icon="clock-rotate-left"
                        title="Kept on this hub"
                        detail={`${read} value${read === 1 ? '' : 's'} logged. Every value is kept for ${daysText(logging.keep.rawDays)}, hourly averages for ${daysText(logging.keep.rollupDays)}${logging.historyBytes !== undefined ? `. ${bytesText(logging.historyBytes)} used` : ''}.`}
                        actions={
                            <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'keep' })}>
                                Change
                            </Button>
                        }
                    />
                </PanelList>
            ) : null}
            {logging ? <PartTitle>External services</PartTitle> : null}
            {logging ? (
                <PanelList data-logging-services="">
                    {logging.influx.map((target) => (
                        <PanelRow
                            key={target.id}
                            icon="database"
                            title={target.id}
                            badges={target.status?.error && !target.off ? <Badge colorPalette="red" variant="subtle">Failing</Badge> : target.off ? <Badge colorPalette="gray" variant="subtle">Disabled</Badge> : null}
                            detail={influxDetail(target)}
                            data-influx={target.id}
                            actions={
                                <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'influx', id: target.id })}>
                                    Change
                                </Button>
                            }
                        />
                    ))}
                    <PanelRow
                        icon="database"
                        title="InfluxDB"
                        detail="Send every logged value to InfluxDB too, to chart it in Grafana or other tools."
                        actions={
                            <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'influx', id: undefined })}>
                                Add an InfluxDB
                            </Button>
                        }
                    />
                </PanelList>
            ) : null}
            {logging ? <PartTitle>What is logged</PartTitle> : null}
            {logging && logging.connections.length === 0 ? (
                <PanelEmpty
                    icon="chart-line"
                    title="Nothing logged yet"
                    text="Choose what to log in a tile's dialog, with Log on the hub, or add a connection here."
                    action={<SectionButton icon="plus" onClick={() => setOpen({ kind: 'addConnection' })}>Add a connection</SectionButton>}
                />
            ) : null}
            {logging?.connections.map((connection) => {
                const values = logging.values.filter((value) => value.connection === connection.id);
                // A receiving connection's values come with its device's pushes (DL-13): none to add, and one removed would come back.
                const isPush = isReceiving(connection.driver);
                const stop = { label: 'Stop logging it', icon: 'trash-can', isDanger: true, onSelect: () => setOpen({ kind: 'removeConnection', id: connection.id }) };
                // One of logging's own can follow a dashboard's connection of its kind (hub-usability.md HB-22).
                const canFollow = !connection.following && logging.dashboardConnections.some((each) => each.driver === connection.driver);
                const follow = { label: "Use a dashboard's connection", icon: 'link', onSelect: () => setOpen({ kind: 'followConnection', id: connection.id }) };

                return (
                    <Stack gap="2" key={connection.id} data-logged-connection={connection.id}>
                        <PanelList>
                            <PanelRow
                                icon={isPush ? 'tower-broadcast' : 'plug'}
                                title={connection.id}
                                detail={isPush ? pushDetail(connection) : connectionDetail(connection)}
                                actions={
                                    isPush ? (
                                        <>
                                            <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'push', id: connection.id })}>
                                                Set up
                                            </Button>
                                            <RowMenu
                                                label={`More for ${connection.id}`}
                                                actions={[{ label: 'Settings', icon: 'sliders', onSelect: () => setOpen({ kind: 'connection', id: connection.id }) }, stop]}
                                            />
                                        </>
                                    ) : (
                                        <>
                                            <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'addValues', id: connection.id })}>
                                                Add values
                                            </Button>
                                            <RowMenu
                                                label={`More for ${connection.id}`}
                                                actions={[{ label: 'Settings', icon: 'sliders', onSelect: () => setOpen({ kind: 'connection', id: connection.id }) }, ...(canFollow ? [follow] : []), stop]}
                                            />
                                        </>
                                    )
                                }
                            />
                            {values.map((value) => {
                                const status = STATUS[value.status];

                                return (
                                    <PanelRow
                                        key={value.signature}
                                        title={value.name}
                                        badges={
                                            <>
                                                {/* A value a tile on a dashboard shows (hub-usability.md HB-20); its line says which. */}
                                                {value.usedBy.length > 0 ? <Badge colorPalette="tilez">On a dashboard</Badge> : null}
                                                {status ? <Badge colorPalette={status.palette} variant="subtle">{status.label}</Badge> : null}
                                            </>
                                        }
                                        detail={detailOf(value)}
                                        data-logged-value={value.signature}
                                        actions={
                                            <RowMenu
                                                label={`More for ${value.name}`}
                                                actions={[
                                                    { label: 'Change', icon: 'pen', onSelect: () => setOpen({ kind: 'value', signature: value.signature }) },
                                                    value.status === 'off'
                                                        ? { label: 'Turn on', icon: 'circle-play', onSelect: () => applyHere({ kind: 'changeValue', signature: value.signature, off: false }) }
                                                        : { label: 'Turn off', icon: 'circle-pause', onSelect: () => applyHere({ kind: 'changeValue', signature: value.signature, off: true }) },
                                                    ...(isPush ? [] : [{ label: 'Remove', icon: 'trash-can', isDanger: true, onSelect: () => applyHere({ kind: 'removeValue', signature: value.signature }) }]),
                                                ]}
                                            />
                                        }
                                    />
                                );
                            })}
                        </PanelList>
                    </Stack>
                );
            })}
            {dialog}
        </MenuSection>
    );
}

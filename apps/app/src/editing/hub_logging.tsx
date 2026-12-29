import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Checkbox, HStack, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { ValueInfo } from '@tilez/driver-sdk';
import { signatureOf } from '@tilez/drivers/signature';
import { PRIMARY_SOURCE, type Dashboard, type DataSource, type ScreenTile, type SlotNeeds } from '@tilez/model';
import { logOnHub, readLoggedSignatures, serverLink } from '../data/casa_server.ts';
import { readSource } from '../data/dashboard.ts';
import { SettingsGroup } from '../settings/settings_ui.tsx';
import { toaster } from '../ui/chakra.tsx';
import { TILE_CATALOG } from './tile_catalog.ts';
import { ChromeNote } from '../ui/chrome_page.tsx';

// Logging a tile's value on the Tilez Hub when its editor says so (docs/specs/data-logging.md DL-25
// to DL-28, issue #49): a checkbox under a source that gives a number or on and off, "Logged on the
// hub" where it is already, and a warning with "Log it" for a sparkline from the hub of a value not
// logged. Only on a device with a hub that logs; what is ticked is logged when the dialog is done.

const NOTICE_MS = 6000;

/** What a reading must be to be logged (DL-9, QDL-17): a number, a level, or on and off; a thermostat's or a light's not. */
const LOGGED_KINDS: ReadonlySet<string> = new Set(['number', 'level', 'onOff']);

/** A source to log, with its dashboard's connection (DL-27). */
export interface SourceToLogHere {
    readonly connection: string;
    readonly driver: string;
    readonly config: Readonly<Record<string, unknown>>;
    readonly params: Readonly<Record<string, unknown>>;
    /** The tile's title; without one, the hub names the value. */
    readonly name?: string | undefined;
    readonly tile?: string;
    readonly source?: string;
}

/** The tile types a setup flow's Choose step logs (QDL-17): a value's number, a switch's on and off; not a thermostat's or a light's. */
export const LOGGED_TILE_TYPES: ReadonlySet<string> = new Set(['value', 'switch']);

/** A dialog's view of its hub's logging. */
export interface HubLogging {
    /** The values the hub logs, by signature. */
    readonly logged: ReadonlySet<string>;
    /** The values ticked here, logged when the dialog is done. */
    readonly toLog: ReadonlySet<string>;
    readonly setToLog: (signature: string, isTicked: boolean) => void;
}

/** A source's signature, as the hub knows its values (DL-2); undefined for a driver that is not built in. */
export function sourceSignature(dashboard: Dashboard, source: DataSource | undefined) : string | undefined {
    const connection = source ? dashboard.connections[source.connection] : undefined;

    return source && connection ? signatureOf(connection.driver, connection.config, source.params) : undefined;
}

/**
 * Whether a slot's source may be logged (DL-26, QDL-17): the slot takes a number, a level, or on and
 * off, and the source gives one; where the driver does not say what it gives, the slot decides.
 */
export function takesLogging(needs: SlotNeeds, gives: ValueInfo | undefined) : boolean {
    if (!needs.gives.some((kind) => LOGGED_KINDS.has(kind))) {
        return false;
    }

    return gives === undefined || LOGGED_KINDS.has(gives.kind);
}

/** A tile's sources; a group has none. */
const sourcesOf = (tile: ScreenTile) : Readonly<Record<string, DataSource>> => ('dataSources' in tile ? tile.dataSources : {});

/**
 * What the hub calls a tile's source: the tile's title, with the source's name where the tile has
 * several (as DL-4 named them). A title that is still its type's ("Value") is none: the hub names
 * the value from its driver then.
 */
export function loggedName(tile: ScreenTile, sourceName: string) : string | undefined {
    const title = tile.label?.trim();
    const defaultTitle = TILE_CATALOG.find((entry) => entry.type === tile.type)?.name;

    if (!title || title === defaultTitle) {
        return undefined;
    }

    return Object.keys(sourcesOf(tile)).length > 1 || sourceName !== PRIMARY_SOURCE ? `${title} – ${sourceName}` : title;
}

/** A history a tile reads from the hub: the value's signature, and what shows it ("sparkline"). */
export interface HubHistoryRead {
    readonly signature: string;
    readonly what: string;
}

/**
 * The histories a tile reads from the hub (DL-28, DL-29): a value tile's sparkline, a graph's series
 * ("graph" where it has one, else by its label or place); each value once.
 */
export function hubHistoryReads(dashboard: Dashboard, tile: ScreenTile) : HubHistoryRead[] {
    const reads: HubHistoryRead[] = [];
    const add = (source: DataSource | undefined, what: string) : void => {
        const signature = sourceSignature(dashboard, source);

        if (signature !== undefined && !reads.some((read) => read.signature === signature)) {
            reads.push({ signature, what });
        }
    };

    if (tile.type === 'value' && tile.options.sparkline?.fromHub === true) {
        add(tile.dataSources[tile.options.source ?? PRIMARY_SOURCE], 'sparkline');
    }

    if (tile.type === 'graph') {
        const { series } = tile.options.graph;

        for (const [index, each] of series.entries()) {
            const label = each.label?.trim();

            if (each.fromHub === true) {
                add(tile.dataSources[each.source], series.length === 1 ? 'graph' : label ? `series “${label}”` : `series ${index + 1}`);
            }
        }
    }

    return reads;
}

/** The signatures the device's hub logs: undefined while asked, and where no hub logs or it is out of reach (DL-25). */
export function useLoggedOnHub(shell: Bridge) : ReadonlySet<string> | undefined {
    const [logged, setLogged] = useState<ReadonlySet<string>>();

    useEffect(() => {
        let isCurrent = true;

        const load = async () : Promise<void> => {
            try {
                const link = await serverLink(shell);
                const signatures = link ? await readLoggedSignatures(shell, link) : undefined;

                if (isCurrent) {
                    setLogged(signatures);
                }
            } catch {
                // A hub out of reach asks nothing (DL-25): the tile is saved as usual.
            }
        };

        void load();

        return () => {
            isCurrent = false;
        };
    }, [shell]);

    return logged;
}

/**
 * The hub's logging for a dialog: undefined while it is asked, and where there is no hub that logs,
 * or it cannot be reached (DL-25: nothing is asked then). `logTicked` logs what was ticked.
 */
export function useHubLogging(shell: Bridge) : { hubLogging: HubLogging | undefined; logTicked: (dashboard: Dashboard, tile: ScreenTile) => void } {
    const logged = useLoggedOnHub(shell);
    const [toLog, setToLogs] = useState<ReadonlySet<string>>(new Set());

    const hubLogging = useMemo(() => (logged === undefined ? undefined : {
        logged,
        toLog,
        setToLog: (signature: string, isTicked: boolean) => setToLogs((before) => {
            const next = new Set(before);

            if (isTicked) {
                next.add(signature);
            } else {
                next.delete(signature);
            }

            return next;
        }),
    }), [logged, toLog]);

    const logTicked = (dashboard: Dashboard, tile: ScreenTile) : void => {
        // Each value once, though several of the tile's sources read it.
        const sources = new Map<string, SourceToLogHere>();

        for (const [name, source] of Object.entries(sourcesOf(tile))) {
            const signature = sourceSignature(dashboard, source);
            const connection = dashboard.connections[source.connection];

            if (connection && signature !== undefined && toLog.has(signature) && !logged?.has(signature) && !sources.has(signature)) {
                sources.set(signature, { connection: source.connection, driver: connection.driver, config: connection.config, params: source.params, name: loggedName(tile, name), tile: tile.id, source: name });
            }
        }

        if (sources.size > 0) {
            void logOnHubNow(shell, [...sources.values()]);
        }
    };

    return { hubLogging, logTicked };
}

/** Asks the hub to log these sources (DL-27), and says how it went. */
export async function logOnHubNow(shell: Bridge, sources: readonly SourceToLogHere[]) : Promise<void> {
    try {
        const link = await serverLink(shell);
        const stored = await readSource(shell);
        const dashboardName = stored === undefined ? 'this device' : stored.kind === 'url' ? stored.url : stored.name;

        if (!link) {
            throw new Error('this device is not paired with a Tilez Hub any more');
        }

        for (const source of sources) {
            await logOnHub(shell, link, {
                dashboard: dashboardName,
                connection: { name: source.connection, driver: source.driver, config: { ...source.config } },
                options: { ...source.params },
                ...(source.name === undefined ? {} : { name: source.name }),
                ...(source.tile === undefined ? {} : { tile: source.tile }),
                ...(source.source === undefined ? {} : { source: source.source }),
            });
        }

        toaster.create({ description: sources.length === 1 ? 'The hub logs it from now on.' : `The hub logs these ${sources.length} values from now on.`, type: 'success', duration: NOTICE_MS });
    } catch (caught) {
        toaster.create({ description: `Not logged on the hub: ${caught instanceof Error ? caught.message : String(caught)}`, type: 'error', duration: NOTICE_MS });
    }
}

/** Under a slot's source (DL-26): "Log on the hub", or that it is. */
export function LogOnHubRow({ hubLogging, signature }: { hubLogging: HubLogging; signature: string }) : ReactNode {
    if (hubLogging.logged.has(signature)) {
        return <ChromeNote status="info" text="Logged on the hub: graphs and trends can show its history." />;
    }

    return (
        <SettingsGroup>
            <Checkbox.Root px="4" py="3" checked={hubLogging.toLog.has(signature)} onCheckedChange={(change) => hubLogging.setToLog(signature, change.checked === true)}>
                <Checkbox.HiddenInput />
                <Checkbox.Control />
                <Checkbox.Label>
                    <Stack gap="0">
                        <Text as="span">Log on the hub</Text>
                        <Text as="span" color="fg.muted" fontSize="sm">
                            Keeps its history, for graphs and trends.
                        </Text>
                    </Stack>
                </Checkbox.Label>
            </Checkbox.Root>
        </SettingsGroup>
    );
}

/** A sparkline or a graph's series from the hub of a value it does not log (DL-28, DL-29): a warning, and the way to log it. */
export function NotLoggedWarning({ hubLogging, signature, what }: { hubLogging: HubLogging; signature: string; what: string }) : ReactNode {
    const words = what === 'sparkline' ? 'trend' : what;
    if (hubLogging.logged.has(signature)) {
        return null;
    }

    if (hubLogging.toLog.has(signature)) {
        return <ChromeNote status="info" text={`The hub starts logging this value when you tap Done; the ${words} fills from then on.`} />;
    }

    return (
        <ChromeNote
            status="warning"
            text={
                <HStack gap="3" justify="space-between" wrap="wrap">
                    <Text as="span">{`The hub doesn't log this value, so the ${words} stays empty.`}</Text>
                    <Button size="xs" variant="outline" onClick={() => hubLogging.setToLog(signature, true)}>
                        Log it
                    </Button>
                </HStack>
            }
        />
    );
}

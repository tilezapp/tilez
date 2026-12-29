import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Box, Button, HStack, IconButton, Image, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { listPlaces, openDashboard, type Place } from '../data/places.ts';
import { isSameDashboard, readStartDashboard, writeStartDashboard, type StartDashboard } from '../data/start_dashboard.ts';
import { copyToStore, deleteFromStore, renameInStore, settleNewDashboardPlace, type StoreKind, type WritableStore } from '../data/stores.ts';
import { NameDialog } from '../settings/dashboards_part.tsx';
import { MoveDashboardsDialog } from '../settings/move_dashboards_dialog.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { goToSettings } from '../settings/settings_navigation.ts';
import { CloudChoice } from '../settings/store_part.tsx';
import type { PlaceKind } from '../settings/place_choices.tsx';
import { AddDashboardDialog } from './add_dashboard_dialog.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { toaster } from '../ui/chakra.tsx';
import { IconTile } from '../ui/brand.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { navigate } from '../ui/route.ts';

// Home (docs/specs/accounts-and-storage.md AS-4 to AS-9): every dashboard this device can open, from
// every place it is linked to, each saying where it is; tapping one opens it. Each has a menu: open
// at start, copy to another place. A suggestion to keep them in Tilez Cloud while they are only on
// the device. Not the settings: those are a button away. Shown at launch unless a dashboard opens at
// start (start_dashboard.ts), and from a dashboard's menu.

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

const PLACE_ICONS: Record<StoreKind, string> = { device: 'mobile-screen', casa: 'server', cloud: 'cloud', url: 'globe' };

interface Row {
    place: Place;
    name: string;
}

export function HomeScreen({ shell }: { shell: Bridge }) : ReactNode {
    const [places, setPlaces] = useState<Place[]>();
    const [start, setStart] = useState<StartDashboard | null>(null);
    const [expanded, setExpanded] = useState<string>();
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    const [revision, setRevision] = useState(0);
    /** Tilez Cloud's form open in the suggestion's card (AS-6, AS-14). */
    const [isAddingCloud, setAddingCloud] = useState(false);
    /** The "+": Add a dashboard (AS-7). */
    const [isAdding, setAdding] = useState(false);
    /** A dashboard being renamed or deleted from its "⋯" (AS-5). */
    const [changing, setChanging] = useState<{ kind: 'rename' | 'delete'; row: Row }>();
    /** Just linked: the question to move this device's dashboards there (AS-12, AS-15). */
    const [moving, setMoving] = useState<'casa' | 'cloud'>();

    useEffect(() => {
        let isCurrent = true;

        void (async () => {
            const [found, startAt] = await Promise.all([listPlaces(shell), readStartDashboard(shell)]);

            if (isCurrent) {
                setPlaces(found);
                setStart(startAt);
            }
        })();

        return () => {
            isCurrent = false;
        };
    }, [shell, revision]);

    const rows: Row[] = (places ?? []).flatMap((place) => place.entries.map((entry) => ({ place, name: entry.name })));
    const keyOf = (row: Row) : string => `${row.place.store.kind}/${row.name}`;
    const startOfRow = (row: Row) : StartDashboard => ({ kind: row.place.store.kind, name: row.name });
    const isOnlyOnDevice = places !== undefined && rows.length > 0 && rows.every((row) => row.place.store.kind === 'device') && !places.some((place) => place.store.kind === 'cloud' || place.store.kind === 'casa');

    const open = async (row: Row) : Promise<void> => {
        setBusy(keyOf(row));
        setError(undefined);

        try {
            await openDashboard(shell, row.place.store.kind, row.name);
            navigate('/');
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    /** In a home on Tilez Cloud now: new dashboards go there (AS-10). Copying this device's: step 4 (AS-15). */
    const inCloud = async () : Promise<void> => {
        await settleNewDashboardPlace(shell);
        setAddingCloud(false);
        toaster.create({ description: 'This device is in your home on Tilez Cloud now.', type: 'success' });
        setRevision((value) => value + 1);
        setMoving('cloud');
    };

    /** The places "+" can still link, for "Load a dashboard from…": none once both are linked. */
    const unlinked: PlaceKind[] = [
        ...(places?.some((place) => place.store.kind === 'casa') ? [] : ['hub' as const]),
        ...(places?.some((place) => place.store.kind === 'cloud') ? [] : ['cloud' as const]),
    ];

    /** After a rename or delete: "Open at start" follows it, or is cleared with it. */
    const changed = async (row: Row, to: string | undefined) : Promise<void> => {
        if (isSameDashboard(start, startOfRow(row))) {
            const next = to === undefined ? null : { kind: row.place.store.kind, name: to };

            await writeStartDashboard(shell, next);
            setStart(next);
        }

        setChanging(undefined);
        setExpanded(undefined);
        setRevision((value) => value + 1);
    };

    const remove = async (row: Row) : Promise<void> => {
        const kind = row.place.store.kind;

        setChanging(undefined);

        if (kind === 'url') {
            return;
        }

        setBusy(keyOf(row));
        setError(undefined);

        try {
            const problem = await deleteFromStore(shell, kind, row.name);

            if (problem) {
                setError(problem);
                return;
            }

            toaster.create({ description: `"${row.name}" is deleted.`, type: 'success' });
            await changed(row, undefined);
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    const toggleStart = async (row: Row) : Promise<void> => {
        const next = isSameDashboard(start, startOfRow(row)) ? null : startOfRow(row);

        await writeStartDashboard(shell, next);
        setStart(next);
        toaster.create({ description: next ? `"${row.name}" opens when the app starts.` : 'Home opens when the app starts.', type: 'success' });
    };

    const copy = async (row: Row, to: WritableStore, where: string) : Promise<void> => {
        setBusy(keyOf(row));
        setError(undefined);

        try {
            if (!(await copyToStore(shell, { kind: row.place.store.kind, name: row.name }, { kind: to, name: row.name }))) {
                throw new Error(`There is a dashboard called "${row.name}" ${where.toLowerCase()} already.`);
            }

            toaster.create({ description: `"${row.name}" is copied: ${where.toLowerCase()} now too.`, type: 'success' });
            setExpanded(undefined);
            setRevision((value) => value + 1);
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    return (
        // Black, with a faint glow of the icon's green at the top (the owner, 2026-11-06: all black
        // was dull).
        <Box className="chrome" height="100%" overflowY="auto" overscrollBehavior="none" bg="black" backgroundImage="radial-gradient(ellipse 90% 40% at 50% -8%, rgba(51, 156, 11, 0.30), transparent 70%)" color="fg" colorPalette="tilez">
            <Stack gap="6" px={{ base: '4', md: '8' }} py={{ base: '6', md: '10' }} maxW="lg" mx="auto">
                <HStack justify="space-between">
                    <HStack gap="3">
                        <Image src="./app-icon.svg" alt="" boxSize="10" borderRadius="lg" />
                        <Text fontSize="2xl" fontWeight="bold">
                            Your dashboards
                        </Text>
                    </HStack>
                    <HStack gap="1">
                        <IconButton variant="ghost" aria-label="Add a dashboard" title="Add a dashboard" onClick={() => setAdding(true)} data-testid="home-add">
                            <IconGlyph name="plus" size={20} color="#e4e4e7" />
                        </IconButton>
                        <IconButton variant="ghost" aria-label="Settings" title="Settings" onClick={() => goToSettings()}>
                            <IconGlyph name="gear" size={20} color="#e4e4e7" />
                        </IconButton>
                    </HStack>
                </HStack>

                {isOnlyOnDevice ? (
                    <Stack
                        gap="3"
                        bg="linear-gradient(135deg, rgba(51, 156, 11, 0.24), rgba(19, 69, 0, 0.40))"
                        borderRadius="xl"
                        borderWidth="1px"
                        borderColor="tilez.muted"
                        p="5"
                        data-testid="suggest-cloud"
                    >
                        <HStack gap="3.5" align="flex-start">
                            <IconTile name="cloud" size={40} />
                            <Stack gap="1">
                                <Text fontWeight="semibold" fontSize="lg">Keep your dashboards safe</Text>
                                <Text color="fg.muted" fontSize="sm">
                                    They are only on this device. In Tilez Cloud they are kept for you, and you can use them on your other devices.
                                </Text>
                            </Stack>
                        </HStack>
                        {isAddingCloud ? (
                            <Box pt="1">
                                <CloudChoice shell={shell} intro={false} onPaired={() => void inCloud()} />
                            </Box>
                        ) : (
                            <Button alignSelf="flex-start" onClick={() => setAddingCloud(true)} data-testid="use-cloud">
                                Use Tilez Cloud
                            </Button>
                        )}
                    </Stack>
                ) : null}

                {error ? <ChromeError text={error} /> : null}

                {places === undefined ? (
                    <HStack justify="center" py="10">
                        <Spinner color="fg.muted" />
                    </HStack>
                ) : (
                    <SettingsGroup>
                        {rows.map((row) => {
                            const key = keyOf(row);
                            const isStart = isSameDashboard(start, startOfRow(row));
                            const others = (places ?? []).filter((place) => place.store.isWritable && place.store.kind !== row.place.store.kind);

                            return (
                                <Box key={key} data-dashboard={row.name} data-place={row.place.store.kind}>
                                    <SettingsRow
                                        icon={PLACE_ICONS[row.place.store.kind]}
                                        tile
                                        title={row.name}
                                        detail={row.place.where}
                                        onClick={() => void open(row)}
                                        end={
                                            <HStack gap="2">
                                                {/* The one the app opens at launch, said so that it stands out (the owner, 2026-11-06). */}
                                                {isStart ? (
                                                    <Badge variant="solid" bg="tilez.solid" color="white" px="2" py="1" borderRadius="full" gap="1" data-testid={`opens-at-start-${row.name}`}>
                                                        <IconGlyph name="play" size={10} color="#ffffff" />
                                                        Opens at start
                                                    </Badge>
                                                ) : null}
                                                {busy === key ? (
                                                    <Spinner size="sm" />
                                                ) : (
                                                    <IconButton
                                                        variant="ghost"
                                                        size="sm"
                                                        aria-label={`More for ${row.name}`}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            setExpanded(expanded === key ? undefined : key);
                                                        }}
                                                    >
                                                        <IconGlyph name="ellipsis" size={16} color="#a1a1aa" />
                                                    </IconButton>
                                                )}
                                            </HStack>
                                        }
                                    />
                                    {expanded === key ? (
                                        <HStack gap="2" px="4" pb="3" ps="14" flexWrap="wrap">
                                            <Button size="xs" variant="outline" onClick={() => void toggleStart(row)}>
                                                {isStart ? 'Don\'t open at start' : 'Open at start'}
                                            </Button>
                                            {others.map((place) => (
                                                <Button key={place.store.kind} size="xs" variant="outline" onClick={() => void copy(row, place.store.kind as WritableStore, place.where)}>
                                                    Copy to {place.store.kind === 'device' ? 'this device' : place.store.title}
                                                </Button>
                                            ))}
                                            {row.place.store.kind === 'url' ? null : (
                                                <>
                                                    <Button size="xs" variant="outline" onClick={() => setChanging({ kind: 'rename', row })}>
                                                        Rename
                                                    </Button>
                                                    <Button size="xs" variant="outline" colorPalette="red" onClick={() => setChanging({ kind: 'delete', row })}>
                                                        Delete
                                                    </Button>
                                                </>
                                            )}
                                        </HStack>
                                    ) : null}
                                </Box>
                            );
                        })}
                        {rows.length === 0 ? <Text color="fg.muted" p="4">No dashboards yet. Make one with +.</Text> : null}
                    </SettingsGroup>
                )}

                {(places ?? []).filter((place) => place.error).map((place) => (
                    <Text key={place.store.kind} color="fg.muted" fontSize="sm">
                        {place.store.title} could not be reached: {place.error}
                    </Text>
                ))}
            </Stack>
            {changing?.kind === 'rename' && changing.row.place.store.kind !== 'url' ? (
                <NameDialog
                    title={`Rename "${changing.row.name}"`}
                    initial={changing.row.name}
                    action="Rename"
                    onClose={() => setChanging(undefined)}
                    onDone={async (name) => {
                        const { row } = changing;

                        if (row.place.store.kind === 'url') {
                            return undefined;
                        }

                        try {
                            const problem = await renameInStore(shell, row.place.store.kind, row.name, name);

                            if (problem) {
                                return problem;
                            }
                        } catch (caught) {
                            return messageOf(caught);
                        }

                        await changed(row, name);

                        return undefined;
                    }}
                />
            ) : null}
            {changing?.kind === 'delete' ? (
                <ConfirmDialog
                    title={`Delete "${changing.row.name}"?`}
                    message={`It is removed ${changing.row.place.where.replace(/^On|^In/, 'from')}. There is no undo.`}
                    confirm="Delete"
                    cancel="Keep it"
                    onConfirm={() => void remove(changing.row)}
                    onCancel={() => setChanging(undefined)}
                />
            ) : null}
            {isAdding ? (
                <AddDashboardDialog
                    shell={shell}
                    unlinked={unlinked}
                    onClose={() => setAdding(false)}
                    onLinked={(store) => {
                        setAdding(false);
                        toaster.create({ description: store === 'cloud' ? 'The dashboards of your home on Tilez Cloud are here now.' : store === 'casa' ? 'The dashboards on your Tilez Hub are here now.' : 'The dashboard at that address is here now.', type: 'success' });
                        setRevision((value) => value + 1);

                        if (store !== 'url') {
                            setMoving(store);
                        }
                    }}
                />
            ) : null}
            {moving ? (
                <MoveDashboardsDialog
                    shell={shell}
                    to={moving}
                    onDone={() => {
                        setMoving(undefined);
                        setRevision((value) => value + 1);
                    }}
                />
            ) : null}
        </Box>
    );
}

import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, Input, NativeSelect, Spinner, Stack, Switch, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { startDriverProbe, type DriverCatalog, type ResolvedDriver } from '@tilez/driver-host';
import type { DriverManifest, TestResult } from '@tilez/driver-sdk';
import { parseHeaders } from '@tilez/drivers/config';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import type { Connection, Dashboard } from '@tilez/model';
import { LiveDataContext, type ConnectionStatus } from '../data/live_data.ts';
import { discoverSystems, type FoundSystem } from '../drivers/discovery.ts';
import { groupByCategory } from '../drivers/driver_groups.ts';
import { DriverInstall } from '../drivers/driver_install.tsx';
import { createDriverWorker, loadDrivers } from '../drivers/drivers.ts';
import { setupFlowOf } from '../drivers/setup/setup_flows.ts';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { HeaderRows } from './header_rows.tsx';
import { configFields, configFrom, configProblems, connectionAddress, isToggledOn, shownValue, type ConfigField } from './config_form.ts';
import { masked, nameProblem, suggestedName } from './connection_names.ts';
import { tilesUsing, type NewSourceTile } from './dashboard_edits.ts';
import { TECHNICAL_FIELD } from '../forms/technical_field.ts';

// The dashboard's connections, in edit mode (dashboard-editor spec §7; the owner chose edit mode,
// 2026-10-16): the list with each connection's driver, address, status and tiles (C-1); adding one
// by its driver, with the systems found on the network first (C-2, M-8); its configuration as a
// form, secrets replace-only (C-3); a test before keeping it (C-4); deleting, saying which tiles use
// it (C-5). Changes go into the working copy, kept with Save like every other edit.

/** What the driver catalog says while it is still loading. */
const LOADING_DRIVERS = 'loading the drivers';

export interface ConnectionsDialogProps {
    shell: Bridge;
    dashboard: Dashboard;
    /** Keeps a connection, under `name`, replacing `previous` (a rename) when given. */
    onKeep: (name: string, connection: Connection, previous: string | undefined) => void;
    onDelete: (name: string) => void;
    onClose: () => void;
    /**
     * Opens on adding a connection and closes once it is kept or left: for the tile dialog, where a
     * tile's data is chosen from a connection that is not there yet (C-6).
     */
    startsAdding?: boolean;
    /**
     * The screen being edited, and how tiles are added to it: a setup flow's Choose step
     * (driver-setup spec DS-6). Not given from the tile dialog (DS-7).
     */
    tiles?: { screenIndex: number; onAdd: (tiles: NewSourceTile[]) => void };
}

/** `byHand`: the form even for a driver with a setup flow, with this configuration filled in (DS-2). */
type View = { kind: 'list' } | { kind: 'drivers' } | { kind: 'install' } | { kind: 'form'; driver: string; name: string | undefined; byHand?: Record<string, unknown> };

const STATUS_WORDS: Record<ConnectionStatus['status'], string> = { ok: 'working', failing: 'not working', waiting: 'waiting for an answer', unused: 'no tiles yet' };

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export function ConnectionsDialog(props: ConnectionsDialogProps) : ReactNode {
    const { shell, dashboard, onKeep, onDelete, onClose, startsAdding = false, tiles } = props;
    const [view, setView] = useState<View>({ kind: startsAdding ? 'drivers' : 'list' });
    const [catalog, setCatalog] = useState<DriverCatalog>();
    const live = useContext(LiveDataContext);
    const [, setStatusVersion] = useState(0);

    useEffect(() => {
        void loadDrivers(shell).then(setCatalog);
    }, [shell]);

    // The list shows each connection's status as it changes, not as it was when the dialog opened.
    const connectionNames = Object.keys(dashboard.connections).join('\u0000');
    useEffect(() => {
        if (!live) {
            return undefined;
        }

        const unsubscribes = connectionNames.split('\u0000').map((name) => live.subscribeConnection(name, () => setStatusVersion((version) => version + 1)));

        return () => {
            for (const unsubscribe of unsubscribes) {
                unsubscribe();
            }
        };
    }, [live, connectionNames]);

    if (view.kind === 'install' && catalog) {
        return (
            <ChromeDialog title="Add a driver" onClose={onClose} focusesField={false} fillsPhone footer={<Button variant="outline" onClick={() => setView({ kind: 'drivers' })}>Back</Button>}>
                <DriverInstall
                    shell={shell}
                    installed={catalog.installed}
                    onInstalled={(manifest) => {
                        // The new driver's connection follows at once (C-7 fits into C-2).
                        void loadDrivers(shell).then((loaded) => {
                            setCatalog(loaded);
                            setView({ kind: 'form', driver: manifest.id, name: undefined });
                        });
                    }}
                />
            </ChromeDialog>
        );
    }

    const resolve = (driver: string) : ResolvedDriver => catalog?.resolve(driver) ?? { ok: false, reason: LOADING_DRIVERS };

    if (view.kind === 'form') {
        const resolved = resolve(view.driver);
        const existing = view.name === undefined ? undefined : dashboard.connections[view.name];
        const finish = () : void => (startsAdding ? onClose() : setView({ kind: 'list' }));

        const flow = resolved.ok && view.byHand === undefined ? setupFlowOf(view.driver, resolved.builtIn) : undefined;
        if (resolved.ok && flow) {
            const base = {
                shell,
                dashboard,
                resolved,
                screenIndex: startsAdding ? undefined : tiles?.screenIndex,
                onAddTiles: startsAdding ? undefined : tiles?.onAdd,
                onByHand: (config: Record<string, unknown>) => setView({ ...view, byHand: config }),
            };

            return existing === undefined || view.name === undefined ? (
                <flow.Setup
                    {...base}
                    onKeep={(name, config) => onKeep(name, { driver: view.driver, config }, undefined)}
                    onOpenConnection={(name) => setView({ kind: 'form', driver: view.driver, name })}
                    onBack={() => setView({ kind: 'drivers' })}
                    onDone={finish}
                />
            ) : (
                <flow.Page
                    {...base}
                    name={view.name}
                    config={existing.config}
                    onKeep={(name, config, previous) => {
                        onKeep(name, { driver: view.driver, config }, previous);
                        setView({ ...view, name });
                    }}
                    onDelete={() => {
                        onDelete(view.name!);
                        setView({ kind: 'list' });
                    }}
                    onBack={() => setView({ kind: 'list' })}
                />
            );
        }

        return (
            <ConnectionForm
                shell={shell}
                dashboard={dashboard}
                driver={view.driver}
                resolved={resolved}
                name={view.name}
                stored={view.byHand ?? existing?.config ?? {}}
                onKeep={(name, config) => {
                    onKeep(name, { driver: view.driver, config }, view.name);
                    if (startsAdding) {
                        onClose();
                    } else {
                        setView({ kind: 'list' });
                    }
                }}
                onDelete={view.name === undefined ? undefined : () => {
                    onDelete(view.name!);
                    setView({ kind: 'list' });
                }}
                onBack={() => setView(view.byHand !== undefined ? { kind: 'form', driver: view.driver, name: view.name } : view.name === undefined ? { kind: 'drivers' } : { kind: 'list' })}
            />
        );
    }

    if (view.kind === 'drivers') {
        // Built-in and installed drivers together, in groups by category (driver-categories.md DC-4).
        const choices: DriverChoice[] = [
            // A receiving driver runs only on a Tilez Hub (data-logging.md DL-13): a dashboard reads its values through the hub's history.
            ...Object.values(BUILT_IN_MANIFESTS).filter((manifest) => manifest.receives !== true).map((manifest) => ({ id: manifest.id, title: manifest.name, detail: manifest.description, manifest })),
            ...(catalog?.installed ?? []).flatMap((driver) => (driver.ok ? [{ id: driver.record.id, title: `${driver.manifest.name} ${driver.record.version}`, detail: driver.manifest.description ?? 'installed', manifest: driver.manifest }] : [])),
        ];

        return (
            <ChromeDialog title="Add a connection" onClose={onClose} focusesField={false} fillsPhone footer={<Button variant="outline" onClick={() => (startsAdding ? onClose() : setView({ kind: 'list' }))}>Back</Button>}>
                {!catalog ? (
                    <HStack gap="2" color="fg.muted">
                        <Spinner size="sm" />
                        <Text>Loading…</Text>
                    </HStack>
                ) : (
                    <Stack gap="5">
                        {groupByCategory(choices, (choice) => choice.manifest).map((group) => (
                            <SettingsGroup key={group.title} title={group.title}>
                                {group.items.map((choice) => (
                                    <SettingsRow key={choice.id} icon="puzzle-piece" title={choice.title} detail={choice.detail} onClick={() => setView({ kind: 'form', driver: choice.id, name: undefined })} />
                                ))}
                            </SettingsGroup>
                        ))}
                        {catalog.profile.userDrivers ? (
                            <SettingsGroup note="It is installed on this device only. Settings › App settings › Drivers lists it.">
                                <SettingsRow icon="plus" title="Not in the list? Install a driver…" detail="From a folder, a zip file or a web address" color="#7bcb55" opens={false} onClick={() => setView({ kind: 'install' })} />
                            </SettingsGroup>
                        ) : null}
                    </Stack>
                )}
            </ChromeDialog>
        );
    }

    const names = Object.keys(dashboard.connections);

    return (
        <ChromeDialog title="Connections" onClose={onClose} focusesField={false} fillsPhone footer={<Button colorPalette="tilez" onClick={onClose}>Done</Button>}>
            <SettingsGroup note="The devices and services this dashboard gets its data from. Changes show at once; Save keeps them.">
                {names.map((name) => {
                    const connection = dashboard.connections[name]!;
                    const resolved = resolve(connection.driver);
                    const address = resolved.ok ? connectionAddress(resolved.manifest.permissions.configHosts, connection.config) : undefined;
                    const status = live?.connectionStatus(name);
                    const tiles = tilesUsing(dashboard, name).length;
                    const detail = [
                        resolved.ok ? resolved.manifest.name : connection.driver,
                        address,
                        status ? (status.status === 'failing' ? `not working: ${masked(status.reason, Object.values(connection.config))}` : STATUS_WORDS[status.status]) : 'not connected yet',
                        tiles === 0 ? undefined : `${tiles} tile${tiles === 1 ? '' : 's'}`,
                    ].filter((part) => part !== undefined).join(' · ');

                    return (
                        <SettingsRow
                            key={name}
                            icon="plug"
                            title={name}
                            detail={detail}
                            color={status?.status === 'failing' ? '#f87171' : undefined}
                            onClick={() => setView({ kind: 'form', driver: connection.driver, name })}
                        />
                    );
                })}
                <SettingsRow icon="plus" title="Add a connection" color="#7bcb55" opens={false} onClick={() => setView({ kind: 'drivers' })} />
            </SettingsGroup>
        </ChromeDialog>
    );
}

/** A driver to pick in Add a connection: built in or installed. */
interface DriverChoice {
    readonly id: string;
    readonly title: string;
    readonly detail: string | undefined;
    readonly manifest: DriverManifest;
}

export interface ConnectionFormProps {
    shell: Bridge;
    /** Whose connections these are: names are checked against them, and tiles using one are named before it is deleted. */
    dashboard: Dashboard;
    driver: string;
    resolved: ResolvedDriver;
    /** The connection's name; undefined for a new one. */
    name: string | undefined;
    stored: Readonly<Record<string, unknown>>;
    onKeep: (name: string, config: Record<string, unknown>) => void;
    onDelete: (() => void) | undefined;
    onBack: () => void;
    /** Under the name; the dashboard's: tiles name the connection. */
    nameHelp?: string;
    /** Why keeping it was refused, by whoever keeps it (the hub). */
    error?: string | undefined;
    /** Above its fields, what to know before changing it: a hub's logging connection that follows a dashboard's. */
    note?: string | undefined;
}

type Tested = { status: 'testing' } | { status: 'done'; result: TestResult } | { status: 'failed'; reason: string };

/** A connection's form (C-3) with its test (C-4); also the hub's logging connections' (data-logging DL-23). */
export function ConnectionForm(props: ConnectionFormProps) : ReactNode {
    const { shell, dashboard, driver, resolved, name, stored, onKeep, onDelete, onBack, error, note, nameHelp = name === undefined ? undefined : 'Tiles that use it keep working when you rename it.' } = props;
    const fields: ConfigField[] = resolved.ok ? configFields(resolved.manifest.configSchema) : [];
    const [typedName, setTypedName] = useState(name ?? suggestedName(dashboard, driver));
    const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.name, shownValue(field, stored[field.name])])));
    const [tested, setTested] = useState<Tested>();
    const [isAskingDelete, setAskingDelete] = useState(false);
    const testResult = useRef<HTMLDivElement>(null);

    // Below a long form, the result would come out of view.
    useEffect(() => {
        if (tested !== undefined && tested.status !== 'testing') {
            testResult.current?.scrollIntoView({ block: 'nearest' });
        }
    }, [tested]);

    const config = configFrom(fields, typed, stored);
    const secrets = fields.flatMap((field) => {
        const value = config[field.name];

        return field.kind === 'secret' ? [value] : field.kind === 'headers' && typeof value === 'string' ? parseHeaders(value).map((header) => header.value) : [];
    });
    const trimmedName = typedName.trim();
    const problemWithName = nameProblem(dashboard, trimmedName, name);
    const problems = configProblems(driver, fields, config);
    const using = name === undefined ? [] : tilesUsing(dashboard, name);

    const test = async () : Promise<void> => {
        if (!resolved.ok) {
            return;
        }

        setTested({ status: 'testing' });
        const probe = startDriverProbe({
            bridge: shell,
            createWorker: createDriverWorker,
            connection: `test-${trimmedName || driver}`,
            driver: resolved.code,
            permissions: resolved.permissions,
            config,
            log: (message) => console.warn(masked(message, secrets)),
        });
        try {
            const result = await probe.ask({ kind: 'test' });
            // What the test obtained (a key the bridge gave when paired): into the form, to keep.
            if (result.ok && result.config) {
                const obtained = Object.entries(result.config).filter(([field]) => fields.some((each) => each.name === field));
                setTyped((before) => ({ ...before, ...Object.fromEntries(obtained) }));
            }
            setTested({ status: 'done', result });
        } catch (error) {
            setTested({ status: 'failed', reason: messageOf(error) });
        } finally {
            probe.dispose();
        }
    };

    if (isAskingDelete) {
        return (
            <ChromeDialog
                title={`Delete "${name}"?`}
                onClose={() => setAskingDelete(false)}
                isQuestion
                footer={
                    <>
                        <Button variant="outline" onClick={() => setAskingDelete(false)}>
                            Keep it
                        </Button>
                        <Button colorPalette="red" onClick={onDelete}>
                            Delete
                        </Button>
                    </>
                }
            >
                <Stack gap="2">
                    <Text>These tiles use it. They will be empty until you give them another connection:</Text>
                    {using.map(({ screen, tile }) => (
                        <Text key={tile.id} color="fg.muted">
                            {screen}: {tile.label || tile.type}
                        </Text>
                    ))}
                </Stack>
            </ChromeDialog>
        );
    }

    const title = name === undefined ? `New ${resolved.ok ? resolved.manifest.name : driver} connection` : name;

    return (
        <ChromeDialog
            title={title}
            onClose={onBack}
            focusesField={name === undefined}
            fillsPhone
            footer={
                <>
                    {onDelete ? (
                        <Button colorPalette="red" variant="ghost" me="auto" onClick={() => (using.length > 0 ? setAskingDelete(true) : onDelete())}>
                            Delete
                        </Button>
                    ) : null}
                    <Button variant="outline" onClick={onBack}>
                        Back
                    </Button>
                    <Button colorPalette="tilez" disabled={problemWithName !== undefined || problems.length > 0} onClick={() => onKeep(trimmedName, config)}>
                        {name === undefined ? 'Add' : 'Keep'}
                    </Button>
                </>
            }
        >
            {!resolved.ok ? (
                resolved.reason === LOADING_DRIVERS ? (
                <HStack gap="3" color="fg.muted"><Spinner size="sm" /><Text>Loading…</Text></HStack>
            ) : (
                <ChromeError text={`Tilez on this device can't use this connection: ${resolved.reason}`} />
            )
            ) : (
                <Stack gap="4">
                    {error ? <ChromeError text={error} /> : null}
                    {note ? <ChromeNote status="info" text={note} /> : null}
                    {name === undefined && resolved.manifest.discovery ? (
                        <FoundOnNetwork
                            shell={shell}
                            manifest={resolved.manifest}
                            onChoose={(system) => setTyped((current) => ({ ...current, ...system.config }))}
                            chosen={typed}
                        />
                    ) : null}
                    <Field.Root invalid={problemWithName !== undefined}>
                        <Field.Label>Name</Field.Label>
                        <Input aria-label="Name" value={typedName} onChange={(event) => setTypedName(event.target.value)} />
                        {nameHelp ? <Field.HelperText>{nameHelp}</Field.HelperText> : null}
                        <Field.ErrorText>{problemWithName}</Field.ErrorText>
                    </Field.Root>
                    {fields.map((field) =>
                        field.kind === 'toggle' ? (
                            <HStack key={field.name} justifyContent="space-between" gap="4">
                                <Stack gap="0">
                                    <Text fontWeight="medium">{field.label}</Text>
                                    {field.description ? (
                                        <Text fontSize="sm" color="fg.muted">
                                            {field.description}
                                        </Text>
                                    ) : null}
                                </Stack>
                                <Switch.Root
                                    checked={isToggledOn(field, typed[field.name] ?? '')}
                                    onCheckedChange={(details) => setTyped((current) => ({ ...current, [field.name]: String(details.checked) }))}
                                >
                                    <Switch.HiddenInput aria-label={field.label} />
                                    <Switch.Control />
                                </Switch.Root>
                            </HStack>
                        ) : (
                            <Field.Root key={field.name} required={field.isRequired}>
                                <Field.Label>
                                    {field.label}
                                    <Field.RequiredIndicator />
                                </Field.Label>
                                {field.kind === 'headers' ? (
                                    <HeaderRows value={typed[field.name] ?? ''} onChange={(text) => setTyped((current) => ({ ...current, [field.name]: text }))} />
                                ) : field.choices ? (
                                    <NativeSelect.Root>
                                        <NativeSelect.Field aria-label={field.label} value={typed[field.name] ?? ''} onChange={(event) => setTyped((current) => ({ ...current, [field.name]: event.target.value }))}>
                                            {field.isRequired && typed[field.name] ? null : <option value="">{field.isRequired ? 'Choose…' : 'Not set'}</option>}
                                            {field.choices.map((choice) => (
                                                <option key={choice.value} value={choice.value}>
                                                    {choice.label}
                                                </option>
                                            ))}
                                        </NativeSelect.Field>
                                        <NativeSelect.Indicator />
                                    </NativeSelect.Root>
                                ) : (
                                    <Input
                                        aria-label={field.label}
                                        type={field.kind === 'secret' ? 'password' : 'text'}
                                        inputMode={field.kind === 'number' ? 'decimal' : undefined}
                                        autoComplete="off"
                                        {...TECHNICAL_FIELD}
                                        placeholder={field.kind === 'secret' && stored[field.name] !== undefined ? 'Saved. Type a new one to change it.' : undefined}
                                        value={typed[field.name] ?? ''}
                                        onChange={(event) => setTyped((current) => ({ ...current, [field.name]: event.target.value }))}
                                    />
                                )}
                                {field.description ? <Field.HelperText>{field.description}</Field.HelperText> : null}
                            </Field.Root>
                        ),
                    )}
                    {problems.length > 0 ? <Text color="fg.muted" fontSize="sm">{problems.join('; ')}.</Text> : null}
                    <HStack gap="3">
                        <Button variant="outline" disabled={problems.length > 0} loading={tested?.status === 'testing'} onClick={() => void test()}>
                            Test the connection
                        </Button>
                    </HStack>
                    {tested !== undefined && tested.status !== 'testing' ? (
                        <Box ref={testResult}>
                            {tested.status === 'failed' ? (
                                <ChromeError text={masked(tested.reason, secrets)} />
                            ) : tested.result.ok ? (
                                <ChromeNote status="success" text={masked(tested.result.detail, secrets)} />
                            ) : (
                                <ChromeError text={`It did not work: ${masked(tested.result.reason, secrets)}`} />
                            )}
                        </Box>
                    ) : null}
                </Stack>
            )}
        </ChromeDialog>
    );
}

/** The driver's systems on the network (M-8), offered first; a choice fills in the address. */
function FoundOnNetwork({ shell, manifest, chosen, onChoose }: { shell: Bridge; manifest: DriverManifest; chosen: Readonly<Record<string, string>>; onChoose: (system: FoundSystem) => void }) : ReactNode {
    const [found, setFound] = useState<FoundSystem[] | string>();
    const discovery = manifest.discovery;

    useEffect(() => {
        if (!discovery) {
            return undefined;
        }

        let isCurrent = true;
        discoverSystems(shell, discovery).then(
            (systems) => isCurrent && setFound(systems),
            (error: unknown) => isCurrent && setFound(messageOf(error)),
        );

        return () => {
            isCurrent = false;
        };
    }, [shell, discovery]);

    let rows: ReactNode;
    if (found === undefined) {
        rows = (
            <HStack gap="2" px="4" py="3" color="fg.muted">
                <Spinner size="sm" />
                <Text>Looking on this network…</Text>
            </HStack>
        );
    } else if (typeof found === 'string') {
        rows = <SettingsRow title={<Text as="span" color="fg.muted">This device cannot look on the network</Text>} detail={found} />;
    } else if (found.length === 0) {
        rows = <SettingsRow title={<Text as="span" color="fg.muted">None found</Text>} detail="Type its address below." />;
    } else {
        rows = found.map((system) => (
            <SettingsRow
                key={system.name}
                icon="wifi"
                title={system.name}
                detail={system.address}
                isCurrent={Object.entries(system.config).every(([key, value]) => chosen[key] === value)}
                opens={false}
                onClick={() => onChoose(system)}
            />
        ));
    }

    return <SettingsGroup title="On this network">{rows}</SettingsGroup>;
}

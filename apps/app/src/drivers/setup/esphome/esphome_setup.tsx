import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, Input, List, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { TestResult } from '@tilez/driver-sdk';
import { masked, nameProblem, suggestedName } from '../../../editing/connection_names.ts';
import { tilesUsing } from '../../../editing/dashboard_edits.ts';
import { TECHNICAL_FIELD } from '../../../forms/technical_field.ts';
import { SettingsGroup, SettingsRow } from '../../../settings/settings_ui.tsx';
import { ChromeDialog } from '../../../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../../../ui/chrome_page.tsx';
import { ChooseTiles } from '../choose_tiles.tsx';
import { DeleteQuestion } from '../delete_question.tsx';
import { openSetupProbe, type ReadyDriver } from '../driver_probe.ts';
import type { ConnectionPageProps, SetupFlowProps } from '../flow_props.ts';
import { Working } from '../steps.tsx';
import { useLatest } from '../use_latest.ts';
import {
    apiConfigOf,
    configOf,
    connectionNameFrom,
    connectionTo,
    esphomeOffers,
    isMetrics,
    LOOKS,
    lookOnNetwork,
    mergeFound,
    metricsConfigOf,
    movedTo,
    newKey,
    typedConfig,
    type EsphomeFound,
    type MetricsPage,
} from './esphome_devices.ts';

// ESPHome's setup flow (esphome-driver spec EH-7, driver-setup spec): find the device, connect, with
// its key where it asks for one, or give it a key where it has none (QE-6), or read it through its
// /metrics page instead (EH-11); name the connection, choose tiles. And an existing connection's page,
// which takes a new key, finds a device that moved, and changes the way in.

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

const WHERE_THE_KEY_IS = 'api: encryption: key:';

/** The driver's test of `config`, with a driver of its own, disposed after. */
async function testWith(shell: Bridge, resolved: ReadyDriver, connection: string, config: Record<string, unknown>) : Promise<TestResult> {
    const probe = openSetupProbe(shell, resolved, connection, config);

    try {
        return await probe.test();
    } catch (error) {
        return { ok: false, reason: messageOf(error) };
    } finally {
        probe.dispose();
    }
}

/** The configuration the connection keeps: what was given, and what the test learned (its MAC, a key it set). */
const kept = (config: Record<string, unknown>, result: Extract<TestResult, { ok: true }>) : Record<string, unknown> => {
    const { setKey: _setKey, ...rest } = config;

    return { ...rest, ...result.config };
};

export function EsphomeChoose(props: Omit<Parameters<typeof ChooseTiles>[0], 'load' | 'note'>) : ReactNode {
    const readsOnly = isMetrics(props.config);

    return <ChooseTiles {...props} load={(probe) => esphomeOffers(probe, readsOnly)} note="Each one ticked becomes a tile on this screen: a light, a thermostat, a switch, a value or a state." />;
}

const READS_ONLY = 'Read only: Tilez reads the device every 15 seconds, and can\'t switch or set anything on it.';

/**
 * Reading the device through its `/metrics` page instead (EH-11), where it has one or that is not
 * known: without a key, and without one of the device's few API connections.
 */
function MetricsOffer({ metrics, onUse }: { metrics: MetricsPage; onUse: () => void }) : ReactNode {
    if (metrics === 'none') {
        return null;
    }

    return (
        <Stack gap="2" borderTopWidth="1px" borderColor="border.muted" pt="4">
            <Text>
                {metrics === 'unknown'
                    ? 'No key at hand? If the device\'s YAML has prometheus:, Tilez can read it without one, read only.'
                    : 'No key at hand? Tilez can read this device without one, read only.'}
            </Text>
            <Text color="fg.muted" fontSize="sm">{READS_ONLY}</Text>
            <HStack>
                <Button variant="outline" onClick={onUse}>
                    Read only, without a key
                </Button>
            </HStack>
        </Stack>
    );
}

// ---- The key ------------------------------------------------------------------------------------

/** Where the device's key is, a field to paste it, and Connect, which tests it (EH-7). */
function EsphomeKey({ shell, resolved, config, connection, onConnected }: { shell: Bridge; resolved: ReadyDriver; config: Record<string, unknown>; connection: string; onConnected: (config: Record<string, unknown>, detail: string) => void }) : ReactNode {
    const [key, setKey] = useState('');
    const [testing, setTesting] = useState<'testing' | TestResult>();
    const typed = key.trim();

    const connect = async () : Promise<void> => {
        const withKey = { ...config, key: typed };
        setTesting('testing');
        const result = await testWith(shell, resolved, connection, withKey);
        if (result.ok) {
            onConnected(kept(withKey, result), result.detail);
        } else {
            setTesting(result);
        }
    };

    return (
        <Stack gap="4">
            <Text>This device needs its encryption key. It is in the device's YAML, in the ESPHome dashboard or your own files:</Text>
            <Box as="pre" fontFamily="mono" fontSize="sm" bg="bg.muted" p="3" borderRadius="md">
                {'api:\n  encryption:\n    key: "…"'}
            </Box>
            <Text color="fg.muted" fontSize="sm">
                Home Assistant shows it too, where the device was added. Copy the key without its quotes.
            </Text>
            <Field.Root>
                <Field.Label>The encryption key</Field.Label>
                <Input aria-label="The encryption key" type="password" autoComplete="off" {...TECHNICAL_FIELD} value={key} onChange={(event) => setKey(event.target.value)} />
            </Field.Root>
            <HStack>
                <Button colorPalette="tilez" disabled={typed === ''} loading={testing === 'testing'} onClick={() => void connect()}>
                    Connect
                </Button>
            </HStack>
            {testing !== undefined && testing !== 'testing' && !testing.ok ? <ChromeError text={masked(testing.reason, [typed])} /> : null}
        </Stack>
    );
}

/**
 * A device without a key of its own (QE-6): what that means, and an offer to give it one. `onGiven`
 * gets the configuration with the new key, what the test found, and the key, to show once.
 */
function EsphomeOfferKey({ shell, resolved, config, connection, onGiven, onWithout }: { shell: Bridge; resolved: ReadyDriver; config: Record<string, unknown>; connection: string; onGiven: (config: Record<string, unknown>, detail: string, key: string) => void; onWithout?: () => void }) : ReactNode {
    const [giving, setGiving] = useState<'giving' | TestResult>();

    const give = async () : Promise<void> => {
        const key = newKey();
        const withKey = { ...config, setKey: key };
        setGiving('giving');
        const result = await testWith(shell, resolved, connection, withKey);
        if (result.ok) {
            onGiven(kept(withKey, result), result.detail, key);
        } else {
            setGiving(result);
        }
    };

    return (
        <Stack gap="4">
            <ChromeNote status="warning" text="This device has no encryption key yet: anyone on this network can read it and control it." />
            <Text>Tilez can give it a key now. After that, only what has the key can use the device: Tilez, and what you give the key to, such as Home Assistant.</Text>
            <List.Root ps="5" gap="1">
                <List.Item>Tilez makes the key and shows it once, for you to keep.</List.Item>
                <List.Item>The device keeps it until it is reset, or installed again with another key in its YAML.</List.Item>
            </List.Root>
            <HStack>
                <Button colorPalette="tilez" loading={giving === 'giving'} onClick={() => void give()}>
                    Give it a key
                </Button>
                {onWithout ? (
                    <Button variant="outline" disabled={giving === 'giving'} onClick={onWithout}>
                        Go on without one
                    </Button>
                ) : null}
            </HStack>
            {giving !== undefined && giving !== 'giving' && !giving.ok ? <ChromeError text={giving.reason} /> : null}
        </Stack>
    );
}

/** The key just given, shown once to keep. */
function KeyGiven({ keyText }: { keyText: string }) : ReactNode {
    return (
        <Stack gap="4">
            <ChromeNote status="success" text="The device now has its key." />
            <Text>Keep this key somewhere safe: Home Assistant, the ESPHome dashboard and other apps need it to connect. Tilez won't show it again.</Text>
            <Box fontFamily="mono" fontSize="sm" bg="bg.muted" p="3" borderRadius="md" userSelect="all" wordBreak="break-all" aria-label="The new key">
                {keyText}
            </Box>
            <Text color="fg.muted" fontSize="sm">
                Put it in the device's YAML under {WHERE_THE_KEY_IS}, or the device loses it the next time it is installed.
            </Text>
        </Stack>
    );
}

// ---- Adding a connection ------------------------------------------------------------------------

// `metrics`: whether the device has a /metrics page to offer instead; `none` once it is the way in.
type AddStep =
    | { kind: 'find' }
    | { kind: 'connecting'; config: Record<string, unknown>; name: string; isAuto: boolean; metrics: MetricsPage }
    | { kind: 'key'; config: Record<string, unknown>; name: string; metrics: MetricsPage }
    | { kind: 'offerKey'; config: Record<string, unknown>; name: string; detail: string }
    | { kind: 'keyGiven'; config: Record<string, unknown>; name: string; detail: string; key: string }
    | { kind: 'failed'; config: Record<string, unknown>; name: string; reason: string; metrics: MetricsPage }
    | { kind: 'connected'; config: Record<string, unknown>; name: string; detail: string }
    | { kind: 'choose'; name: string; config: Record<string, unknown> };

/** Adding an ESPHome connection (EH-7). */
export function EsphomeSetup(props: SetupFlowProps) : ReactNode {
    const { shell, dashboard, resolved, screenIndex, onAddTiles, onByHand, onKeep, onOpenConnection, onBack, onDone } = props;
    const [step, setStep] = useState<AddStep>({ kind: 'find' });
    const [found, setFound] = useState<EsphomeFound[] | string>();
    const [isLooking, setLooking] = useState(true);
    const [typed, setTyped] = useState('');
    const hasAdvanced = useRef(false);

    useEffect(() => {
        let isCurrent = true;
        // While the flow is open, a few times: an ESP device answers few questions (EH-7).
        const look = async () : Promise<void> => {
            let devices: EsphomeFound[] = [];

            for (let round = 0; round < LOOKS && isCurrent; round++) {
                try {
                    devices = mergeFound(devices, await lookOnNetwork(shell));
                } catch (error) {
                    if (isCurrent && round === 0) {
                        setFound(messageOf(error));
                    }
                    break;
                }

                if (isCurrent) {
                    setFound(devices);
                }
            }

            if (isCurrent) {
                setLooking(false);
            }
        };
        void look();

        return () => {
            isCurrent = false;
        };
    }, []);

    // One device found by the first look, not connected yet: straight on to it. A later look does
    // not move on by itself, which could take the step away while an address is being typed; nor
    // does the first, once the user has moved on (an address typed and used before it ended).
    useEffect(() => {
        if (hasAdvanced.current || !Array.isArray(found)) {
            return;
        }

        hasAdvanced.current = true;
        if (step.kind !== 'find' || found.length !== 1) {
            return;
        }

        const [only] = found;
        if (only && connectionTo(dashboard, only) === undefined) {
            setStep({ kind: 'connecting', config: configOf(only), name: only.name, isAuto: true, metrics: only.metrics });
        }
    }, [found, dashboard]);

    // Connecting: a test without a key says what comes next.
    const connecting = step.kind === 'connecting' ? step : undefined;
    useEffect(() => {
        if (!connecting) {
            return;
        }

        let isCurrent = true;
        void testWith(shell, resolved, 'new', connecting.config).then((result) => {
            if (!isCurrent) {
                return;
            }
            if (result.ok && result.canSetKey) {
                setStep({ kind: 'offerKey', config: kept(connecting.config, result), name: connecting.name, detail: result.detail });
            } else if (result.ok) {
                setStep({ kind: 'connected', config: kept(connecting.config, result), name: connecting.name, detail: result.detail });
            } else if (result.needsPairing) {
                setStep({ kind: 'key', config: connecting.config, name: connecting.name, metrics: connecting.metrics });
            } else {
                setStep({ kind: 'failed', config: connecting.config, name: connecting.name, reason: result.reason, metrics: connecting.metrics });
            }
        });

        return () => {
            isCurrent = false;
        };
    }, [connecting]);

    const byHand = (config: Record<string, unknown>) : ReactNode => (
        <Button variant="ghost" me="auto" onClick={() => onByHand(config)}>
            Set it up by hand
        </Button>
    );
    const toFind = () : void => setStep({ kind: 'find' });
    const throughMetrics = (from: { config: Record<string, unknown>; name: string; metrics: MetricsPage }) : void => {
        const port = typeof from.metrics === 'number' ? from.metrics : undefined;

        setStep({ kind: 'connecting', config: metricsConfigOf(from.config, port), name: from.name, isAuto: false, metrics: 'none' });
    };

    if (step.kind === 'connecting' || step.kind === 'key' || step.kind === 'offerKey' || step.kind === 'failed') {
        let body: ReactNode;
        switch (step.kind) {
            case 'connecting':
                body = <Working text="Connecting…" />;
                break;

            case 'key':
                body = (
                    <Stack gap="6">
                        <EsphomeKey shell={shell} resolved={resolved} config={step.config} connection="new" onConnected={(config, detail) => setStep({ kind: 'connected', config, name: step.name, detail })} />
                        <MetricsOffer metrics={step.metrics} onUse={() => throughMetrics(step)} />
                    </Stack>
                );
                break;

            case 'offerKey':
                body = (
                    <EsphomeOfferKey
                        shell={shell}
                        resolved={resolved}
                        config={step.config}
                        connection="new"
                        onGiven={(config, detail, key) => setStep({ kind: 'keyGiven', config, name: step.name, detail, key })}
                        onWithout={() => setStep({ kind: 'connected', config: step.config, name: step.name, detail: step.detail })}
                    />
                );
                break;

            case 'failed':
                body = (
                    <Stack gap="6">
                        <Stack gap="4">
                            <ChromeError text={step.reason} />
                            <HStack>
                                <Button colorPalette="tilez" onClick={() => setStep({ kind: 'connecting', config: step.config, name: step.name, isAuto: false, metrics: step.metrics })}>
                                    Try again
                                </Button>
                            </HStack>
                        </Stack>
                        <MetricsOffer metrics={step.metrics} onUse={() => throughMetrics(step)} />
                    </Stack>
                );
                break;
        }

        return (
            <ChromeDialog
                title={`Connect to ${step.name}`}
                onClose={onBack}
                fillsPhone
                footer={
                    <>
                        {byHand(step.config)}
                        <Button variant="outline" onClick={toFind}>
                            {step.kind === 'connecting' && step.isAuto ? 'Not this one?' : 'Back'}
                        </Button>
                    </>
                }
            >
                {body}
            </ChromeDialog>
        );
    }

    if (step.kind === 'keyGiven') {
        return (
            <ChromeDialog
                title="The device's key"
                onClose={onBack}
                fillsPhone
                footer={
                    <Button colorPalette="tilez" onClick={() => setStep({ kind: 'connected', config: step.config, name: step.name, detail: step.detail })}>
                        I have kept it
                    </Button>
                }
            >
                <KeyGiven keyText={step.key} />
            </ChromeDialog>
        );
    }

    if (step.kind === 'connected') {
        return (
            <EsphomeConnected
                {...props}
                detail={step.detail}
                config={step.config}
                deviceName={step.name}
                onAdd={(name) => {
                    onKeep(name, step.config);
                    if (onAddTiles && screenIndex !== undefined) {
                        setStep({ kind: 'choose', name, config: step.config });
                    } else {
                        onDone();
                    }
                }}
                onBack={toFind}
            />
        );
    }

    if (step.kind === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <EsphomeChoose
                shell={shell}
                resolved={resolved}
                dashboard={dashboard}
                name={step.name}
                config={step.config}
                screenIndex={screenIndex}
                onAdd={(tiles) => {
                    onAddTiles(tiles);
                    onDone();
                }}
                onSkip={onDone}
            />
        );
    }

    const address = typed.trim();
    let rows: ReactNode;
    if (found === undefined || (Array.isArray(found) && found.length === 0 && isLooking)) {
        rows = <Working text="Looking on this network…" />;
    } else if (typeof found === 'string' || found.length === 0) {
        rows = <SettingsRow title={<Text as="span" color="fg.muted">None found</Text>} detail={typeof found === 'string' ? `This device cannot look on the network: ${found}` : 'Type its address below.'} />;
    } else {
        rows = found.map((device) => {
            const existing = connectionTo(dashboard, device);

            return (
                <SettingsRow
                    key={device.mac ?? device.address}
                    icon="microchip"
                    title={device.name}
                    detail={[device.address, device.about, existing ? `already connected as ${existing}` : undefined].filter(Boolean).join(' · ')}
                    onClick={() => (existing ? onOpenConnection(existing) : setStep({ kind: 'connecting', config: configOf(device), name: device.name, isAuto: false, metrics: device.metrics }))}
                />
            );
        });
    }

    return (
        <ChromeDialog
            title="Connect an ESPHome device"
            onClose={onBack}
            focusesField={false}
            fillsPhone
            footer={
                <>
                    {byHand(address ? typedConfig(address) : {})}
                    <Button variant="outline" onClick={onBack}>
                        Back
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <SettingsGroup title="Found on this network">
                    {rows}
                    {Array.isArray(found) && found.length > 0 && isLooking ? <Working text="Still looking…" /> : null}
                </SettingsGroup>
                <Field.Root>
                    <Field.Label>Or type its address</Field.Label>
                    <HStack w="full">
                        <Input aria-label="Its address" {...TECHNICAL_FIELD} placeholder="192.168.1.60" value={typed} onChange={(event) => setTyped(event.target.value)} />
                        <Button variant="outline" disabled={address === ''} onClick={() => setStep({ kind: 'connecting', config: typedConfig(address), name: address, isAuto: false, metrics: 'unknown' })}>
                            Use it
                        </Button>
                    </HStack>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

/** Connected: what the test found, and the connection's name, from the device's. */
function EsphomeConnected({ dashboard, config, detail, deviceName, onByHand, onAdd, onBack }: SetupFlowProps & { config: Record<string, unknown>; detail: string; deviceName: string; onAdd: (name: string) => void }) : ReactNode {
    const [typedName, setTypedName] = useState(() => suggestedName(dashboard, connectionNameFrom(deviceName)));
    const trimmed = typedName.trim();
    const problem = nameProblem(dashboard, trimmed, undefined);

    return (
        <ChromeDialog
            title="Connected"
            onClose={onBack}
            fillsPhone
            footer={
                <>
                    <Button variant="ghost" me="auto" onClick={() => onByHand(config)}>
                        Set it up by hand
                    </Button>
                    <Button variant="outline" onClick={onBack}>
                        Back
                    </Button>
                    <Button colorPalette="tilez" disabled={problem !== undefined} onClick={() => onAdd(trimmed)}>
                        Add
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <ChromeNote status="success" text={detail} />
                {isMetrics(config) ? <ChromeNote status="info" text={`${READS_ONLY} Anyone on this network can read it this way.`} /> : null}
                {!isMetrics(config) && config.key === undefined ? <ChromeNote status="info" text="It has no key: anyone on this network can read and control it." /> : null}
                <Field.Root invalid={problem !== undefined}>
                    <Field.Label>Name</Field.Label>
                    <Input aria-label="Name" value={typedName} onChange={(event) => setTypedName(event.target.value)} />
                    <Field.ErrorText>{problem}</Field.ErrorText>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

// ---- An existing connection ---------------------------------------------------------------------

type Moved = { status: 'looking' } | { status: 'found'; device: EsphomeFound } | { status: 'not found' };

/** An ESPHome connection's page (DS-5, EH-7). */
export function EsphomeConnectionPage(props: ConnectionPageProps) : ReactNode {
    const { shell, dashboard, resolved, name, config, screenIndex, onAddTiles, onByHand, onKeep, onDelete, onBack } = props;
    const [mode, setMode] = useState<'page' | 'key' | 'offerKey' | 'keyGiven' | 'choose' | 'delete'>('page');
    const [givenKey, setGivenKey] = useState('');
    /** Changing the way in (EH-11): being tested, or why it could not be. */
    const [switching, setSwitching] = useState<'testing' | string>();
    /** The configuration over the API that asked for a key, while it is typed. */
    const [keyConfig, setKeyConfig] = useState<Record<string, unknown>>();
    const [tested, setTested] = useState<TestResult>();
    const [moved, setMoved] = useState<Moved>();
    const [typedName, setTypedName] = useState(name);
    const trimmed = typedName.trim();
    const problem = nameProblem(dashboard, trimmed, name);
    const using = tilesUsing(dashboard, name);
    const configText = JSON.stringify(config);
    const driver = useLatest({ shell, resolved });

    useEffect(() => {
        const current = JSON.parse(configText) as Record<string, unknown>;
        const { shell: device, resolved: ready } = driver.current;
        let isCurrent = true;
        setTested(undefined);
        setMoved(undefined);

        const check = async () : Promise<void> => {
            const result = await testWith(device, ready, name, current);
            if (!isCurrent) {
                return;
            }

            setTested(result);
            // Not answering where it was: look for the device by its MAC.
            if (result.ok || result.needsPairing || current.mac === undefined) {
                return;
            }

            setMoved({ status: 'looking' });
            const found = movedTo(current, await lookOnNetwork(device).catch(() => []));
            if (isCurrent) {
                setMoved(found ? { status: 'found', device: found } : { status: 'not found' });
            }
        };
        void check();

        return () => {
            isCurrent = false;
        };
    }, [driver, name, configText]);

    const readsOnly = isMetrics(config);

    /** Tests the connection with its other way in, and keeps it; over the API, a key may be asked for first. */
    const switchTo = async (next: Record<string, unknown>) : Promise<void> => {
        setSwitching('testing');
        const result = await testWith(shell, resolved, name, next);

        if (result.ok) {
            setSwitching(undefined);
            onKeep(name, kept(next, result), name);
        } else if (result.needsPairing) {
            setSwitching(undefined);
            setKeyConfig(next);
            setMode('key');
        } else {
            setSwitching(result.reason);
        }
    };

    const backToPage = () : void => {
        setKeyConfig(undefined);
        setMode('page');
    };

    if (mode === 'key') {
        return (
            <ChromeDialog title={keyConfig ? 'The device\'s key' : 'A new key'} onClose={backToPage} fillsPhone footer={<Button variant="outline" onClick={backToPage}>Back</Button>}>
                <EsphomeKey
                    shell={shell}
                    resolved={resolved}
                    config={keyConfig ?? config}
                    connection={name}
                    onConnected={(withKey) => {
                        onKeep(name, withKey, name);
                        backToPage();
                    }}
                />
            </ChromeDialog>
        );
    }

    if (mode === 'offerKey') {
        return (
            <ChromeDialog title="Give the device a key" onClose={() => setMode('page')} fillsPhone footer={<Button variant="outline" onClick={() => setMode('page')}>Back</Button>}>
                <EsphomeOfferKey
                    shell={shell}
                    resolved={resolved}
                    config={config}
                    connection={name}
                    onGiven={(withKey, _detail, key) => {
                        onKeep(name, withKey, name);
                        setGivenKey(key);
                        setMode('keyGiven');
                    }}
                />
            </ChromeDialog>
        );
    }

    if (mode === 'keyGiven') {
        return (
            <ChromeDialog
                title="The device's key"
                onClose={() => setMode('page')}
                fillsPhone
                footer={
                    <Button colorPalette="tilez" onClick={() => setMode('page')}>
                        I have kept it
                    </Button>
                }
            >
                <KeyGiven keyText={givenKey} />
            </ChromeDialog>
        );
    }

    if (mode === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <EsphomeChoose
                shell={shell}
                resolved={resolved}
                dashboard={dashboard}
                name={name}
                config={config}
                screenIndex={screenIndex}
                onAdd={(tiles) => {
                    onAddTiles(tiles);
                    setMode('page');
                }}
                onSkip={() => setMode('page')}
            />
        );
    }

    if (mode === 'delete') {
        return <DeleteQuestion name={name} using={using} onKeep={() => setMode('page')} onDelete={onDelete} />;
    }

    return (
        <ChromeDialog
            title={name}
            onClose={onBack}
            focusesField={false}
            fillsPhone
            footer={
                <>
                    <Button colorPalette="red" variant="ghost" me="auto" onClick={() => (using.length > 0 ? setMode('delete') : onDelete())}>
                        Delete
                    </Button>
                    <Button variant="outline" onClick={() => onByHand(config)}>
                        Set it up by hand
                    </Button>
                    <Button colorPalette="tilez" onClick={onBack}>
                        Done
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <SettingsGroup title="ESPHome device">
                    <SettingsRow
                        icon="microchip"
                        title={String(config.host ?? 'no address')}
                        detail={[readsOnly ? 'read only' : config.key === undefined ? 'no key' : 'with a key', using.length === 1 ? '1 tile' : `${using.length} tiles`].join(' · ')}
                    />
                </SettingsGroup>
                {tested === undefined ? <Working text="Testing the connection…" /> : null}
                {tested?.ok ? <ChromeNote status="success" text={tested.detail} /> : null}
                {tested?.ok && tested.canSetKey ? (
                    <Stack gap="2">
                        <ChromeNote status="warning" text="This device has no encryption key yet: anyone on this network can read it and control it." />
                        <HStack>
                            <Button colorPalette="tilez" onClick={() => setMode('offerKey')}>
                                Give it a key…
                            </Button>
                        </HStack>
                    </Stack>
                ) : null}
                {tested && !tested.ok ? <ChromeError text={masked(tested.reason, [config.key])} /> : null}
                {tested && !tested.ok && tested.needsPairing ? (
                    <HStack>
                        <Button colorPalette="tilez" onClick={() => setMode('key')}>
                            New key
                        </Button>
                    </HStack>
                ) : null}
                {moved?.status === 'looking' ? <Working text="Looking for the device on this network…" /> : null}
                {moved?.status === 'found' ? (
                    <Stack gap="2">
                        <ChromeNote status="info" text={`The device is now at ${moved.device.address}.`} />
                        <HStack>
                            <Button colorPalette="tilez" onClick={() => onKeep(name, { ...config, host: moved.device.address }, name)}>
                                Use {moved.device.address}
                            </Button>
                        </HStack>
                    </Stack>
                ) : null}
                {moved?.status === 'not found' ? <ChromeNote status="warning" text="The device is not on this network. If its address changed, type the new one with Set it up by hand." /> : null}
                {onAddTiles && screenIndex !== undefined && tested?.ok ? (
                    <HStack>
                        <Button variant="outline" onClick={() => setMode('choose')}>
                            Add tiles…
                        </Button>
                    </HStack>
                ) : null}
                <Stack gap="2">
                    <Text color="fg.muted" fontSize="sm">
                        {readsOnly
                            ? 'Live, Tilez shows changes at once and can switch and set the device. It needs the device\'s key, if it has one.'
                            : 'Read only, Tilez needs no key, but reads the device every 15 seconds and can\'t switch or set it. The device\'s YAML needs prometheus: for this.'}
                    </Text>
                    <HStack>
                        <Button variant="outline" loading={switching === 'testing'} onClick={() => void switchTo(readsOnly ? apiConfigOf(config) : metricsConfigOf(config))}>
                            {readsOnly ? 'Connect live instead' : 'Switch to read only'}
                        </Button>
                    </HStack>
                    {switching !== undefined && switching !== 'testing' ? <ChromeError text={masked(switching, [config.key])} /> : null}
                </Stack>
                <Field.Root invalid={problem !== undefined}>
                    <Field.Label>Name</Field.Label>
                    <HStack w="full">
                        <Input aria-label="Name" value={typedName} onChange={(event) => setTypedName(event.target.value)} />
                        <Button variant="outline" disabled={problem !== undefined || trimmed === name} onClick={() => onKeep(trimmed, config, name)}>
                            Rename
                        </Button>
                    </HStack>
                    <Field.HelperText>Tiles that use it keep working when you rename it.</Field.HelperText>
                    <Field.ErrorText>{problem}</Field.ErrorText>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

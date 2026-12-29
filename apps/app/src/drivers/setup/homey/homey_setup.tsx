import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, Input, List, Stack, Text } from '@chakra-ui/react';
import type { TestResult } from '@tilez/driver-sdk';
import { masked, nameProblem, suggestedName } from '../../../editing/connection_names.ts';
import { tilesUsing } from '../../../editing/dashboard_edits.ts';
import { SettingsGroup, SettingsRow } from '../../../settings/settings_ui.tsx';
import { ChromeDialog } from '../../../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../../../ui/chrome_page.tsx';
import { ChooseTiles } from '../choose_tiles.tsx';
import { DeleteQuestion } from '../delete_question.tsx';
import { openSetupProbe, type ReadyDriver } from '../driver_probe.ts';
import type { ConnectionPageProps, FlowBase, SetupFlowProps } from '../flow_props.ts';
import { Working } from '../steps.tsx';
import { useLatest } from '../use_latest.ts';
import { configOf, connectionTo, homeyOffers, lookOnNetwork, movedTo, type HomeyFound } from './homey_hubs.ts';
import { TECHNICAL_FIELD } from '../../../forms/technical_field.ts';

// Homey's setup flow (homey-driver spec §6, driver-setup spec): find the Homey, paste an API key
// made in Homey's web app, name the connection, choose tiles; and an existing connection's page,
// which takes a new key and finds a Homey that moved.

const WEB_APP = 'https://my.homey.app';

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export function HomeyChoose(props: Omit<Parameters<typeof ChooseTiles>[0], 'load' | 'note'>) : ReactNode {
    return <ChooseTiles {...props} load={homeyOffers} note="Each one ticked becomes a tile on this screen: a light, a thermostat, a switch or a value." />;
}

// ---- The API key --------------------------------------------------------------------------------

/**
 * Where to make an API key, a field to paste it, and Connect, which tests it (HO-8). `onConnected`
 * gets the configuration with the key and the Homey's id the test learned, and what it found.
 */
function HomeyKey({ resolved, shell, config, connection, onConnected }: Pick<FlowBase, 'shell'> & { resolved: ReadyDriver; config: Record<string, unknown>; connection: string; onConnected: (config: Record<string, unknown>, detail: string) => void }) : ReactNode {
    const [key, setKey] = useState('');
    const [testing, setTesting] = useState<'testing' | TestResult>();
    const typed = key.trim();

    const connect = async () : Promise<void> => {
        const withKey = { ...config, key: typed };
        const probe = openSetupProbe(shell, resolved, connection, withKey);
        setTesting('testing');
        let result: TestResult;
        try {
            result = await probe.test();
        } catch (error) {
            result = { ok: false, reason: messageOf(error) };
        } finally {
            probe.dispose();
        }
        if (result.ok) {
            onConnected({ ...withKey, ...result.config }, result.detail);
        } else {
            setTesting(result);
        }
    };

    return (
        <Stack gap="4">
            <Text>Tilez needs an API key from the Homey. To make one:</Text>
            <List.Root as="ol" ps="5" gap="1">
                <List.Item>
                    Open the Homey web app at{' '}
                    <Box as="span" fontFamily="mono" userSelect="all">
                        {WEB_APP}
                    </Box>
                    , and choose this Homey.
                </List.Item>
                <List.Item>Choose Settings, then API keys.</List.Item>
                <List.Item>Choose New API key and name it "Tilez".</List.Item>
                <List.Item>Allow it to view and control devices, view zones, view the system, view and control Logic (for variables), and view and start flows.</List.Item>
                <List.Item>Create it, copy the key, and paste it here.</List.Item>
            </List.Root>
            <Field.Root>
                <Field.Label>The API key</Field.Label>
                <Input aria-label="The API key" type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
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

// ---- Adding a connection ------------------------------------------------------------------------

type AddStep =
    | { kind: 'find' }
    | { kind: 'key'; config: Record<string, unknown>; name: string; isAuto: boolean }
    | { kind: 'connected'; config: Record<string, unknown>; detail: string }
    | { kind: 'choose'; name: string; config: Record<string, unknown> };

/** Adding a Homey connection (HO-7 to HO-11). */
export function HomeySetup(props: SetupFlowProps) : ReactNode {
    const { shell, dashboard, resolved, screenIndex, onAddTiles, onByHand, onKeep, onOpenConnection, onBack, onDone } = props;
    const [step, setStep] = useState<AddStep>({ kind: 'find' });
    const [found, setFound] = useState<HomeyFound[] | string>();
    const [typed, setTyped] = useState('');
    const hasAdvanced = useRef(false);

    useEffect(() => {
        let isCurrent = true;
        // Once, when the flow opens.
        lookOnNetwork(shell).then(
            (homeys) => isCurrent && setFound(homeys),
            (error: unknown) => isCurrent && setFound(messageOf(error)),
        );

        return () => {
            isCurrent = false;
        };
    }, []);

    // One Homey found, not connected yet: straight on to its key (HO-7).
    useEffect(() => {
        if (hasAdvanced.current || !Array.isArray(found) || found.length !== 1) {
            return;
        }

        hasAdvanced.current = true;
        const [only] = found;
        if (only && connectionTo(dashboard, only) === undefined) {
            setStep({ kind: 'key', config: configOf(only), name: only.name, isAuto: true });
        }
    }, [found, dashboard]);

    if (step.kind === 'key') {
        return (
            <ChromeDialog
                title={`Connect to ${step.name}`}
                onClose={onBack}
                fillsPhone
                footer={
                    <>
                        <Button variant="ghost" me="auto" onClick={() => onByHand(step.config)}>
                            Set it up by hand
                        </Button>
                        <Button variant="outline" onClick={() => setStep({ kind: 'find' })}>
                            {step.isAuto ? 'Not this one?' : 'Back'}
                        </Button>
                    </>
                }
            >
                <HomeyKey shell={shell} resolved={resolved} config={step.config} connection="new" onConnected={(config, detail) => setStep({ kind: 'connected', config, detail })} />
            </ChromeDialog>
        );
    }

    if (step.kind === 'connected') {
        return (
            <HomeyConnected
                {...props}
                detail={step.detail}
                config={step.config}
                onAdd={(name) => {
                    onKeep(name, step.config);
                    if (onAddTiles && screenIndex !== undefined) {
                        setStep({ kind: 'choose', name, config: step.config });
                    } else {
                        onDone();
                    }
                }}
                onBack={() => setStep({ kind: 'find' })}
            />
        );
    }

    if (step.kind === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <HomeyChoose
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
    if (found === undefined) {
        rows = <Working text="Looking on this network…" />;
    } else if (typeof found === 'string' || found.length === 0) {
        rows = <SettingsRow title={<Text as="span" color="fg.muted">None found</Text>} detail={typeof found === 'string' ? `This device cannot look on the network: ${found}` : 'Type its address below.'} />;
    } else {
        rows = found.map((homey) => {
            const existing = connectionTo(dashboard, homey);

            return (
                <SettingsRow
                    key={homey.id ?? homey.address}
                    icon="house"
                    title={homey.name}
                    detail={[homey.address, existing ? `already connected as ${existing}` : undefined].filter(Boolean).join(' · ')}
                    onClick={() => (existing ? onOpenConnection(existing) : setStep({ kind: 'key', config: configOf(homey), name: homey.name, isAuto: false }))}
                />
            );
        });
    }

    return (
        <ChromeDialog
            title="Connect a Homey"
            onClose={onBack}
            focusesField={false}
            fillsPhone
            footer={
                <>
                    <Button variant="ghost" me="auto" onClick={() => onByHand(address ? { host: address } : {})}>
                        Set it up by hand
                    </Button>
                    <Button variant="outline" onClick={onBack}>
                        Back
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <SettingsGroup title="Found on this network">{rows}</SettingsGroup>
                <Field.Root>
                    <Field.Label>Or type its address</Field.Label>
                    <HStack w="full">
                        <Input aria-label="Its address" {...TECHNICAL_FIELD} placeholder="192.168.1.50" value={typed} onChange={(event) => setTyped(event.target.value)} />
                        <Button variant="outline" disabled={address === ''} onClick={() => setStep({ kind: 'key', config: { host: address }, name: address, isAuto: false })}>
                            Use it
                        </Button>
                    </HStack>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

/** Connected (HO-10): what the test found, and the connection's name. */
function HomeyConnected({ dashboard, config, detail, onByHand, onAdd, onBack }: SetupFlowProps & { config: Record<string, unknown>; detail: string; onAdd: (name: string) => void }) : ReactNode {
    const [typedName, setTypedName] = useState(() => suggestedName(dashboard, 'homey'));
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

type Moved = { status: 'looking' } | { status: 'found'; homey: HomeyFound } | { status: 'not found' };

/** A Homey connection's page (DS-5, HO-12). */
export function HomeyConnectionPage(props: ConnectionPageProps) : ReactNode {
    const { shell, dashboard, resolved, name, config, screenIndex, onAddTiles, onByHand, onKeep, onDelete, onBack } = props;
    const [mode, setMode] = useState<'page' | 'key' | 'choose' | 'delete'>('page');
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
        const probe = openSetupProbe(device, ready, name, current);
        let isCurrent = true;
        setTested(undefined);
        setMoved(undefined);

        const check = async () : Promise<void> => {
            let result: TestResult;
            try {
                result = await probe.test();
            } catch (error) {
                result = { ok: false, reason: messageOf(error) };
            } finally {
                probe.dispose();
            }
            if (!isCurrent) {
                return;
            }

            setTested(result);
            // Not answering where it was: look for the Homey by its id (HO-12).
            if (result.ok || result.needsPairing || current.homeyId === undefined) {
                return;
            }

            setMoved({ status: 'looking' });
            const homey = movedTo(current, await lookOnNetwork(device).catch(() => []));
            if (isCurrent) {
                setMoved(homey ? { status: 'found', homey } : { status: 'not found' });
            }
        };
        void check();

        return () => {
            isCurrent = false;
            probe.dispose();
        };
    }, [driver, name, configText]);

    if (mode === 'key') {
        return (
            <ChromeDialog title="A new API key" onClose={() => setMode('page')} fillsPhone footer={<Button variant="outline" onClick={() => setMode('page')}>Back</Button>}>
                <HomeyKey
                    shell={shell}
                    resolved={resolved}
                    config={config}
                    connection={name}
                    onConnected={(withKey) => {
                        onKeep(name, withKey, name);
                        setMode('page');
                    }}
                />
            </ChromeDialog>
        );
    }

    if (mode === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <HomeyChoose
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
                <SettingsGroup title="Homey">
                    <SettingsRow icon="house" title={String(config.host ?? 'no address')} detail={using.length === 1 ? '1 tile' : `${using.length} tiles`} />
                </SettingsGroup>
                {tested === undefined ? <Working text="Testing the connection…" /> : null}
                {tested?.ok ? <ChromeNote status="success" text={tested.detail} /> : null}
                {tested && !tested.ok ? <ChromeError text={masked(tested.reason, [config.key])} /> : null}
                {tested && !tested.ok && tested.needsPairing ? (
                    <HStack>
                        <Button colorPalette="tilez" onClick={() => setMode('key')}>
                            New API key
                        </Button>
                    </HStack>
                ) : null}
                {moved?.status === 'looking' ? <Working text="Looking for the Homey on this network…" /> : null}
                {moved?.status === 'found' ? (
                    <Stack gap="2">
                        <ChromeNote status="info" text={`The Homey is now at ${moved.homey.address}.`} />
                        <HStack>
                            <Button colorPalette="tilez" onClick={() => onKeep(name, { ...config, host: moved.homey.address }, name)}>
                                Use {moved.homey.address}
                            </Button>
                        </HStack>
                    </Stack>
                ) : null}
                {moved?.status === 'not found' ? <ChromeNote status="warning" text="The Homey is not on this network. If its address changed, type the new one with Set it up by hand." /> : null}
                {onAddTiles && screenIndex !== undefined && tested?.ok ? (
                    <HStack>
                        <Button variant="outline" onClick={() => setMode('choose')}>
                            Add tiles…
                        </Button>
                    </HStack>
                ) : null}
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

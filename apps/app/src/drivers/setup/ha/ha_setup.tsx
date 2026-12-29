import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, Input, List, Stack, Text } from '@chakra-ui/react';
import type { TestResult } from '@tilez/driver-sdk';
import { masked, nameProblem, suggestedName } from '../../../editing/connection_names.ts';
import { tilesUsing } from '../../../editing/dashboard_edits.ts';
import { SettingsGroup, SettingsRow } from '../../../settings/settings_ui.tsx';
import { ChromeDialog } from '../../../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../../../ui/chrome_page.tsx';
import { ChooseTiles, type OfferedGroup } from '../choose_tiles.tsx';
import { DeleteQuestion } from '../delete_question.tsx';
import { openSetupProbe, type ReadyDriver, type SetupProbe } from '../driver_probe.ts';
import type { ConnectionPageProps, FlowBase, SetupFlowProps } from '../flow_props.ts';
import { Working } from '../steps.tsx';
import { useLatest } from '../use_latest.ts';
import { addressOf, configOf, connectionTo, lookOnNetwork, offersFromEntities, type HaInstanceFound } from './ha_instances.ts';
import { TECHNICAL_FIELD } from '../../../forms/technical_field.ts';

// Home Assistant's setup flow (home-assistant-driver spec §6, driver-setup spec): find the
// instance, paste a long-lived token made in its profile (the owner's choice over signing in),
// name the connection, choose tiles; and an existing connection's page, which takes a new token.

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

async function haOffers(probe: SetupProbe) : Promise<OfferedGroup[]> {
    return offersFromEntities(await probe.choices('entity', {}));
}

export function HaChoose(props: Omit<Parameters<typeof ChooseTiles>[0], 'load' | 'note'>) : ReactNode {
    return <ChooseTiles {...props} load={haOffers} note="Each one ticked becomes a tile on this screen: a light, a switch, a thermostat or a value." />;
}

// ---- The token ----------------------------------------------------------------------------------

/**
 * Where to make a token, a field to paste it, and Connect, which tests it (HA-10). `onConnected`
 * gets the configuration with the token, and what the test found.
 */
function HaToken({ resolved, shell, config, connection, onConnected }: Pick<FlowBase, 'shell'> & { resolved: ReadyDriver; config: Record<string, unknown>; connection: string; onConnected: (config: Record<string, unknown>, detail: string) => void }) : ReactNode {
    const [token, setToken] = useState('');
    const [testing, setTesting] = useState<'testing' | TestResult>();
    const typed = token.trim();

    const connect = async () : Promise<void> => {
        const withToken = { ...config, token: typed };
        const probe = openSetupProbe(shell, resolved, connection, withToken);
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
            onConnected(withToken, result.detail);
        } else {
            setTesting(result);
        }
    };

    return (
        <Stack gap="4">
            <Text>Tilez needs a long-lived access token from Home Assistant. To make one:</Text>
            <List.Root as="ol" ps="5" gap="1">
                <List.Item>
                    Open Home Assistant at{' '}
                    <Box as="span" fontFamily="mono" userSelect="all">
                        {addressOf(config)}
                    </Box>
                </List.Item>
                <List.Item>Choose your name, at the bottom left, then the Security tab.</List.Item>
                <List.Item>Under Long-lived access tokens, choose Create token, and name it "Tilez".</List.Item>
                <List.Item>Copy the token, and paste it here.</List.Item>
            </List.Root>
            <Field.Root>
                <Field.Label>The token</Field.Label>
                <Input aria-label="The token" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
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
    | { kind: 'token'; config: Record<string, unknown>; name: string; isAuto: boolean }
    | { kind: 'connected'; config: Record<string, unknown>; detail: string }
    | { kind: 'choose'; name: string; config: Record<string, unknown> };

/** Adding a Home Assistant connection (HA-9 to HA-12). */
export function HaSetup(props: SetupFlowProps) : ReactNode {
    const { shell, dashboard, resolved, screenIndex, onAddTiles, onByHand, onKeep, onOpenConnection, onBack, onDone } = props;
    const [step, setStep] = useState<AddStep>({ kind: 'find' });
    const [found, setFound] = useState<HaInstanceFound[] | string>();
    const [typed, setTyped] = useState('');
    const hasAdvanced = useRef(false);

    useEffect(() => {
        let isCurrent = true;
        // Once, when the flow opens.
        lookOnNetwork(shell).then(
            (instances) => isCurrent && setFound(instances),
            (error: unknown) => isCurrent && setFound(messageOf(error)),
        );

        return () => {
            isCurrent = false;
        };
    }, []);

    // One instance found, not connected yet: straight on to its token (HA-9).
    useEffect(() => {
        if (hasAdvanced.current || !Array.isArray(found) || found.length !== 1) {
            return;
        }

        hasAdvanced.current = true;
        const [only] = found;
        if (only && connectionTo(dashboard, only) === undefined) {
            setStep({ kind: 'token', config: configOf(only), name: only.name, isAuto: true });
        }
    }, [found, dashboard]);

    if (step.kind === 'token') {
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
                <HaToken shell={shell} resolved={resolved} config={step.config} connection="new" onConnected={(config, detail) => setStep({ kind: 'connected', config, detail })} />
            </ChromeDialog>
        );
    }

    if (step.kind === 'connected') {
        return (
            <HaConnected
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
            <HaChoose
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
        rows = found.map((instance) => {
            const existing = connectionTo(dashboard, instance);

            return (
                <SettingsRow
                    key={`${instance.address}:${instance.port}`}
                    icon="house"
                    title={instance.name}
                    detail={[instance.port === 8123 ? instance.address : `${instance.address}:${instance.port}`, instance.version ? `version ${instance.version}` : undefined, existing ? `already connected as ${existing}` : undefined].filter(Boolean).join(' · ')}
                    onClick={() => (existing ? onOpenConnection(existing) : setStep({ kind: 'token', config: configOf(instance), name: instance.name, isAuto: false }))}
                />
            );
        });
    }

    return (
        <ChromeDialog
            title="Connect Home Assistant"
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
                        <Input aria-label="Its address" {...TECHNICAL_FIELD} placeholder="192.168.1.10 or https://ha.example.com" value={typed} onChange={(event) => setTyped(event.target.value)} />
                        <Button variant="outline" disabled={address === ''} onClick={() => setStep({ kind: 'token', config: { host: address }, name: address, isAuto: false })}>
                            Use it
                        </Button>
                    </HStack>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

/** Connected (HA-11): what the test found, and the connection's name. */
function HaConnected({ dashboard, config, detail, onByHand, onAdd, onBack }: SetupFlowProps & { config: Record<string, unknown>; detail: string; onAdd: (name: string) => void }) : ReactNode {
    const [typedName, setTypedName] = useState(() => suggestedName(dashboard, 'homeassistant'));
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

/** A Home Assistant connection's page (DS-5, HA-13). */
export function HaConnectionPage(props: ConnectionPageProps) : ReactNode {
    const { shell, dashboard, resolved, name, config, screenIndex, onAddTiles, onByHand, onKeep, onDelete, onBack } = props;
    const [mode, setMode] = useState<'page' | 'token' | 'choose' | 'delete'>('page');
    const [tested, setTested] = useState<TestResult>();
    const [typedName, setTypedName] = useState(name);
    const trimmed = typedName.trim();
    const problem = nameProblem(dashboard, trimmed, name);
    const using = tilesUsing(dashboard, name);
    const configText = JSON.stringify(config);
    const driver = useLatest({ shell, resolved });

    useEffect(() => {
        const probe = openSetupProbe(driver.current.shell, driver.current.resolved, name, JSON.parse(configText) as Record<string, unknown>);
        let isCurrent = true;
        setTested(undefined);
        probe.test().then(
            (result) => isCurrent && setTested(result),
            (error: unknown) => isCurrent && setTested({ ok: false, reason: messageOf(error) }),
        ).finally(() => probe.dispose());

        return () => {
            isCurrent = false;
            probe.dispose();
        };
    }, [driver, name, configText]);

    if (mode === 'token') {
        return (
            <ChromeDialog title="A new token" onClose={() => setMode('page')} fillsPhone footer={<Button variant="outline" onClick={() => setMode('page')}>Back</Button>}>
                <HaToken
                    shell={shell}
                    resolved={resolved}
                    config={config}
                    connection={name}
                    onConnected={(withToken) => {
                        onKeep(name, withToken, name);
                        setMode('page');
                    }}
                />
            </ChromeDialog>
        );
    }

    if (mode === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <HaChoose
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
                <SettingsGroup title="Home Assistant">
                    <SettingsRow icon="house" title={addressOf(config)} detail={using.length === 1 ? '1 tile' : `${using.length} tiles`} />
                </SettingsGroup>
                {tested === undefined ? <Working text="Testing the connection…" /> : null}
                {tested?.ok ? <ChromeNote status="success" text={tested.detail} /> : null}
                {tested && !tested.ok ? <ChromeError text={masked(tested.reason, [config.token])} /> : null}
                {tested && !tested.ok && tested.needsPairing ? (
                    <HStack>
                        <Button colorPalette="tilez" onClick={() => setMode('token')}>
                            New token
                        </Button>
                    </HStack>
                ) : null}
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

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Field, HStack, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { TestResult } from '@tilez/driver-sdk';
import type { Dashboard } from '@tilez/model';
import { masked, nameProblem, suggestedName } from '../../../editing/connection_names.ts';
import { tilesUsing, type NewSourceTile } from '../../../editing/dashboard_edits.ts';
import { SettingsGroup, SettingsRow } from '../../../settings/settings_ui.tsx';
import { ChromeDialog } from '../../../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../../../ui/chrome_page.tsx';
import { ChooseTiles, type OfferedGroup } from '../choose_tiles.tsx';
import { DeleteQuestion } from '../delete_question.tsx';
import { openSetupProbe, type ReadyDriver, type SetupProbe } from '../driver_probe.ts';
import type { ConnectionPageProps, SetupFlowProps } from '../flow_props.ts';
import { WaitStep, Working } from '../steps.tsx';
import { useLatest } from '../use_latest.ts';
import { waitForUser } from '../wait_for_user.ts';
import { HueBridgePicture } from './hue_bridge_picture.tsx';
import { connectionTo, lookOnline, lookOnNetwork, mergeBridges, movedTo, type HueBridgeFound } from './hue_bridges.ts';
import { TECHNICAL_FIELD } from '../../../forms/technical_field.ts';

// Hue's setup flow (hue-driver spec §9, driver-setup spec): find the bridge, wait for its link
// button, name the connection, choose tiles; and an existing connection's page, which pairs again
// and finds a moved bridge.

const ASK_EVERY_MS = 2_000;
const BUTTON_LIMIT_MS = 90_000;
/** The kinds the Choose step offers, in its order, and whether they are ticked at first (QS-1). */
const CHOOSE_KINDS = [
    { kind: 'room', title: 'Rooms', isTicked: true },
    { kind: 'zone', title: 'Zones', isTicked: true },
    { kind: 'light', title: 'Lights', isTicked: false },
] as const;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** What HU-26 offers: rooms, zones and lights, each as a light tile reading it whole. */
async function hueOffers(probe: SetupProbe) : Promise<OfferedGroup[]> {
    return Promise.all(
        CHOOSE_KINDS.map(async ({ kind, title, isTicked }) => ({
            title,
            items: (await probe.choices('item', { kind })).map((choice) => ({ key: `${kind}:${choice.value}`, label: choice.label, detail: choice.detail, isTicked, tile: { type: 'light' as const, params: { kind, item: choice.value } } })),
        })),
    );
}

/** HU-26 with the shared step. */
export function HueChoose(props: { shell: Bridge; resolved: ReadyDriver; dashboard: Dashboard; name: string; config: Record<string, unknown>; screenIndex: number; onAdd: (tiles: NewSourceTile[]) => void; onSkip: () => void }) : ReactNode {
    return <ChooseTiles {...props} load={hueOffers} note="Each one ticked becomes a light tile on this screen." />;
}

// ---- Pairing ------------------------------------------------------------------------------------

type Pairing = { status: 'waiting'; secondsLeft: number | undefined } | { status: 'timeout' } | { status: 'failed'; reason: string };

/** Waits for the link button (HU-24); `onPaired` gets the configuration with the new key and the bridge id. */
function HuePairing({ shell, resolved, connection, config, onPaired }: { shell: Bridge; resolved: ReadyDriver; connection: string; config: Record<string, unknown>; onPaired: (config: Record<string, unknown>) => void }) : ReactNode {
    const [pairing, setPairing] = useState<Pairing>({ status: 'waiting', secondsLeft: undefined });
    const [attempt, setAttempt] = useState(0);
    const paired = useLatest(onPaired);
    const driver = useLatest({ shell, resolved });
    const configText = JSON.stringify(config);

    useEffect(() => {
        const leaving = new AbortController();
        const start = { ...(JSON.parse(configText) as Record<string, unknown>) };
        delete start.key;
        const probe = openSetupProbe(driver.current.shell, driver.current.resolved, connection, start);
        setPairing({ status: 'waiting', secondsLeft: undefined });

        const run = async () : Promise<void> => {
            const outcome = await waitForUser(() => probe.test(), {
                intervalMs: ASK_EVERY_MS,
                limitMs: BUTTON_LIMIT_MS,
                signal: leaving.signal,
                onTick: (secondsLeft) => setPairing({ status: 'waiting', secondsLeft }),
            });
            probe.dispose();
            if (outcome.kind === 'canceled') {
                return;
            }
            if (outcome.kind === 'timeout') {
                setPairing({ status: 'timeout' });

                return;
            }

            const { result } = outcome;
            if (result.ok && result.config?.key) {
                paired.current({ ...start, ...result.config });
            } else {
                setPairing({ status: 'failed', reason: result.ok ? 'The bridge did not let Tilez in. Try again.' : masked(result.reason, []) });
            }
        };
        void run();

        return () => {
            leaving.abort();
            probe.dispose();
        };
    }, [driver, paired, connection, configText, attempt]);

    if (pairing.status === 'failed') {
        return (
            <Stack gap="3">
                <ChromeError text={pairing.reason} />
                <HStack>
                    <Button colorPalette="tilez" onClick={() => setAttempt((count) => count + 1)}>
                        Try again
                    </Button>
                </HStack>
            </Stack>
        );
    }

    return (
        <WaitStep
            picture={<HueBridgePicture />}
            instruction="Press the round button on top of the bridge."
            secondsLeft={pairing.status === 'waiting' ? pairing.secondsLeft : undefined}
            timedOut={pairing.status === 'timeout' ? { text: 'The button was not pressed in time.', onRetry: () => setAttempt((count) => count + 1) } : undefined}
        />
    );
}

// ---- Adding a connection ------------------------------------------------------------------------

type Found = HueBridgeFound[] | string | undefined;

type AddStep =
    | { kind: 'find' }
    | { kind: 'pair'; bridge: { address: string; name: string }; isAuto: boolean }
    | { kind: 'connected'; config: Record<string, unknown> }
    | { kind: 'choose'; name: string; config: Record<string, unknown> };

export type HueSetupProps = SetupFlowProps;

/** Adding a Hue connection (HU-22 to HU-26). */
export function HueSetup(props: HueSetupProps) : ReactNode {
    const { shell, dashboard, resolved, screenIndex, onAddTiles, onByHand, onKeep, onOpenConnection, onBack, onDone } = props;
    const [step, setStep] = useState<AddStep>({ kind: 'find' });
    const [network, setNetwork] = useState<Found>();
    const [online, setOnline] = useState<Found | 'asking'>();
    const [typed, setTyped] = useState('');
    const hasAdvanced = useRef(false);

    useEffect(() => {
        let isCurrent = true;
        // Once, when the flow opens.
        lookOnNetwork(shell).then(
            (found) => isCurrent && setNetwork(found),
            (error: unknown) => isCurrent && setNetwork(messageOf(error)),
        );

        return () => {
            isCurrent = false;
        };
    }, []);

    const askOnline = () : void => {
        setOnline('asking');
        lookOnline(shell).then(setOnline, (error: unknown) => setOnline(messageOf(error)));
    };

    // Nothing on the network (or no way to look): Signify's finder, once (HU-23).
    useEffect(() => {
        if (online === undefined && (typeof network === 'string' || (Array.isArray(network) && network.length === 0))) {
            askOnline();
        }
    }, [network]);

    // One bridge found, not connected yet: straight on to its button (HU-22).
    useEffect(() => {
        if (hasAdvanced.current || !Array.isArray(network) || network.length !== 1) {
            return;
        }

        hasAdvanced.current = true;
        const [only] = network;
        if (only && connectionTo(dashboard, only) === undefined) {
            setStep({ kind: 'pair', bridge: only, isAuto: true });
        }
    }, [network, dashboard]);

    if (step.kind === 'pair') {
        return (
            <ChromeDialog
                title={`Connect to ${step.bridge.name}`}
                onClose={onBack}
                focusesField={false}
                fillsPhone
                footer={
                    <>
                        <Button variant="ghost" me="auto" onClick={() => onByHand({ host: step.bridge.address })}>
                            Set it up by hand
                        </Button>
                        <Button variant="outline" onClick={() => setStep({ kind: 'find' })}>
                            {step.isAuto ? 'Not this one?' : 'Back'}
                        </Button>
                    </>
                }
            >
                <HuePairing shell={shell} resolved={resolved} connection="new" config={{ host: step.bridge.address }} onPaired={(config) => setStep({ kind: 'connected', config })} />
            </ChromeDialog>
        );
    }

    if (step.kind === 'connected') {
        return (
            <HueConnected
                {...props}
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
            <HueChoose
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

    const all = mergeBridges(Array.isArray(network) ? network : [], Array.isArray(online) ? online : []);
    const address = typed.trim();
    let rows: ReactNode;
    if (network === undefined) {
        rows = <Working text="Looking on this network…" />;
    } else if (all.length === 0) {
        rows = <SettingsRow title={<Text as="span" color="fg.muted">{online === 'asking' ? 'None on this network. Looking online…' : 'None found'}</Text>} detail={typeof network === 'string' ? `This device cannot look on the network: ${network}` : 'Type its address below.'} />;
    } else {
        rows = all.map((bridge) => {
            const existing = connectionTo(dashboard, bridge);

            return (
                <SettingsRow
                    key={bridge.id ?? bridge.address}
                    icon="wifi"
                    title={bridge.name}
                    detail={[bridge.address, bridge.isOnline ? 'found online' : undefined, existing ? `already connected as ${existing}` : undefined].filter(Boolean).join(' · ')}
                    onClick={() => (existing ? onOpenConnection(existing) : setStep({ kind: 'pair', bridge, isAuto: false }))}
                />
            );
        });
    }

    return (
        <ChromeDialog
            title="Connect a Hue Bridge"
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
                <SettingsGroup title="Bridges found">{rows}</SettingsGroup>
                {online === undefined && network !== undefined ? (
                    <HStack>
                        <Button variant="outline" size="sm" onClick={askOnline}>
                            Look online
                        </Button>
                        <Text color="fg.muted" fontSize="sm">
                            Philips Hue can find your bridge online.
                        </Text>
                    </HStack>
                ) : null}
                {typeof online === 'string' ? <ChromeNote status="info" text={online} /> : null}
                {online === 'asking' && all.length > 0 ? <Working text="Looking online…" /> : null}
                {Array.isArray(online) && Array.isArray(network) && online.every((bridge) => network.some((each) => each.id === bridge.id || each.address === bridge.address)) ? (
                    // Said, so that "Look online" does not seem to have done nothing (the Chrome check, 2026-11-07).
                    <ChromeNote status="info" text={online.length === 0 ? 'No bridges found online either.' : 'No other bridges found online.'} />
                ) : null}
                <Field.Root>
                    <Field.Label>Or type its address</Field.Label>
                    <HStack w="full">
                        <Input aria-label="Its address" {...TECHNICAL_FIELD} placeholder="192.168.1.20" value={typed} onChange={(event) => setTyped(event.target.value)} />
                        <Button variant="outline" disabled={address === ''} onClick={() => setStep({ kind: 'pair', bridge: { address, name: address }, isAuto: false })}>
                            Use it
                        </Button>
                    </HStack>
                </Field.Root>
            </Stack>
        </ChromeDialog>
    );
}

/** Connected (HU-25): what the bridge has, and the connection's name. */
function HueConnected({ shell, dashboard, resolved, config, onByHand, onAdd, onBack }: HueSetupProps & { config: Record<string, unknown>; onAdd: (name: string) => void }) : ReactNode {
    const [tested, setTested] = useState<TestResult>();
    const [typedName, setTypedName] = useState(() => suggestedName(dashboard, 'hue'));
    const trimmed = typedName.trim();
    const problem = nameProblem(dashboard, trimmed, undefined);

    const driver = useLatest({ shell, resolved });
    const configText = JSON.stringify(config);

    useEffect(() => {
        const probe = openSetupProbe(driver.current.shell, driver.current.resolved, 'new', JSON.parse(configText) as Record<string, unknown>);
        let isCurrent = true;
        probe.test().then(
            (result) => isCurrent && setTested(result),
            (error: unknown) => isCurrent && setTested({ ok: false, reason: messageOf(error) }),
        ).finally(() => probe.dispose());

        return () => {
            isCurrent = false;
            probe.dispose();
        };
    }, [driver, configText]);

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
                {tested === undefined ? <Working text="Checking the bridge…" /> : null}
                {tested?.ok ? <ChromeNote status="success" text={tested.detail} /> : null}
                {tested && !tested.ok ? <ChromeError text={`Connected, but Tilez could not get the lights and rooms from the bridge: ${masked(tested.reason, [config.key])}`} /> : null}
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

type Moved = { status: 'looking' } | { status: 'found'; bridge: HueBridgeFound } | { status: 'not found' };

export type HueConnectionPageProps = ConnectionPageProps;

/** A Hue connection's page (DS-5, HU-27, HU-28). */
export function HueConnectionPage(props: HueConnectionPageProps) : ReactNode {
    const { shell, dashboard, resolved, name, config, screenIndex, onAddTiles, onByHand, onKeep, onDelete, onBack } = props;
    const [mode, setMode] = useState<'page' | 'pair' | 'choose' | 'delete'>('page');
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
            // Not answering where it was: look for the bridge by its id (HU-27).
            if (result.ok || result.needsPairing || result.waiting || current.bridgeId === undefined) {
                return;
            }

            setMoved({ status: 'looking' });
            let found = await lookOnNetwork(device).catch(() => []);
            if (movedTo(current, found) === undefined) {
                found = mergeBridges(found, await lookOnline(device).catch(() => []));
            }
            const bridge = movedTo(current, found);
            if (isCurrent) {
                setMoved(bridge ? { status: 'found', bridge } : { status: 'not found' });
            }
        };
        void check();

        return () => {
            isCurrent = false;
            probe.dispose();
        };
    }, [driver, name, configText]);

    if (mode === 'pair') {
        return (
            <ChromeDialog title="Connect again" onClose={() => setMode('page')} focusesField={false} fillsPhone footer={<Button variant="outline" onClick={() => setMode('page')}>Back</Button>}>
                <HuePairing
                    shell={shell}
                    resolved={resolved}
                    connection={name}
                    config={config}
                    onPaired={(paired) => {
                        onKeep(name, paired, name);
                        setMode('page');
                    }}
                />
            </ChromeDialog>
        );
    }

    if (mode === 'choose' && onAddTiles && screenIndex !== undefined) {
        return (
            <HueChoose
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

    const secrets = [config.key];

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
                <SettingsGroup title="The bridge">
                    <SettingsRow icon="plug" title={String(config.host ?? 'no address')} detail={[using.length === 1 ? '1 tile' : `${using.length} tiles`].filter(Boolean).join(' · ')} />
                </SettingsGroup>
                {tested === undefined ? <Working text="Testing the connection…" /> : null}
                {tested?.ok ? <ChromeNote status="success" text={tested.detail} /> : null}
                {tested && !tested.ok ? <ChromeError text={masked(tested.reason, secrets)} /> : null}
                {tested && !tested.ok && tested.needsPairing ? (
                    <HStack>
                        <Button colorPalette="tilez" onClick={() => setMode('pair')}>
                            Connect again
                        </Button>
                    </HStack>
                ) : null}
                {moved?.status === 'looking' ? <Working text="Looking for the bridge on this network…" /> : null}
                {moved?.status === 'found' ? (
                    <Stack gap="2">
                        <ChromeNote status="info" text={`The bridge is now at ${moved.bridge.address}.`} />
                        <HStack>
                            <Button colorPalette="tilez" onClick={() => onKeep(name, { ...config, host: moved.bridge.address }, name)}>
                                Use this address
                            </Button>
                        </HStack>
                    </Stack>
                ) : null}
                {moved?.status === 'not found' ? <ChromeNote status="warning" text="The bridge is not on this network. If its address changed, type the new one with Set it up by hand." /> : null}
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

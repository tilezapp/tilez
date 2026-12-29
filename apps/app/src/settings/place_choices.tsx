import { Fragment, useState, type ReactNode } from 'react';
import { Box, Button, Field, Input, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge, BrowsedService } from '@tilez/bridge';
import { readServerInfo } from '../data/casa_server.ts';
import { DashboardError } from '../data/dashboard.ts';
import { ChromeError } from '../ui/chrome_page.tsx';
import { readStoreSettings, writeStoreSettings } from '../data/stores.ts';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';
import { CloudChoice, PairServerForm, pairOrSignIn, useFoundServers, WebAddressForm } from './store_part.tsx';

// "Load a dashboard from…": the places a device can be linked to, each opened in place under its row
// (docs/specs/accounts-and-storage.md AS-2): a local Tilez Hub (those found in the home, used at once
// as settings FS-3, or by its address) and Tilez Cloud (into a home there is: a device's code or the
// home's login), and a web address (a dashboard file, read-only). On the first start's Load (a hub,
// Tilez Cloud), in Home's "+" for the places not linked yet, and in Settings → Dashboard storage (AS-21).

export type PlaceKind = 'hub' | 'cloud' | 'url';

/** The store a place is once linked. */
export type LinkedStore = 'casa' | 'cloud' | 'url';

function messageOf(error: unknown) : string {
    const issues = error instanceof DashboardError ? error.issues.map((issue) => `\n- ${issue}`).join('') : '';

    return `${error instanceof Error ? error.message : String(error)}${issues}`;
}

/**
 * A found server whose way in is being asked for: a code, the hub's PIN (hub-pairing.md HP-12), or a
 * name and password where a hub from before 2026-11-13 has users.
 */
interface Pairing {
    server: BrowsedService;
    way: 'code' | 'pin' | 'password';
}

/** The fields under a found server for its code or PIN, or its user's name and password. */
function PairingFields({ pairing, isBusy, onPair }: { pairing: Pairing; isBusy: boolean; onPair: (way: { code: string } | { user: string; password: string }) => void }) : ReactNode {
    const [code, setCode] = useState('');
    const [user, setUser] = useState('');
    const [password, setPassword] = useState('');
    const isPin = pairing.way === 'pin';

    if (pairing.way === 'password') {
        return (
            <Stack gap="3" p="4">
                <Field.Root>
                    <Field.Label>Name</Field.Label>
                    <Input value={user} autoComplete="username" aria-label="Name" onChange={(event) => setUser(event.target.value)} />
                </Field.Root>
                <Field.Root>
                    <Field.Label>Password</Field.Label>
                    <Input type="password" value={password} autoComplete="current-password" aria-label="Password" onChange={(event) => setPassword(event.target.value)} />
                </Field.Root>
                <Button colorPalette="tilez" alignSelf="flex-start" disabled={user.trim() === '' || password === ''} loading={isBusy} onClick={() => onPair({ user, password })}>
                    Sign in
                </Button>
            </Stack>
        );
    }

    return (
        <Stack gap="3" p="4">
            <Field.Root>
                <Field.Label>{isPin ? 'PIN' : 'Code'}</Field.Label>
                <Input placeholder={isPin ? '123456' : 'ABCD-EFGH'} inputMode={isPin ? 'numeric' : undefined} value={code} aria-label={isPin ? 'PIN' : 'Code'} autoFocus onChange={(event) => setCode(event.target.value)} />
                <Field.HelperText>{isPin ? "The hub's PIN, from whoever runs it. A one-time code works too." : "From whoever runs the hub: its admin page makes one, under Browsers and apps."}</Field.HelperText>
            </Field.Root>
            <Button colorPalette="tilez" alignSelf="flex-start" disabled={code.trim() === ''} loading={isBusy} onClick={() => onPair({ code: code.trim() })}>
                Join
            </Button>
        </Stack>
    );
}

export interface PlaceChoicesProps {
    shell: Bridge;
    /** The places offered, in this order. */
    kinds: readonly PlaceKind[];
    /** The device is linked to the place now: its Tilez Hub (`casa`), its Tilez Cloud (`cloud`), a web address (`url`). */
    onLinked: (store: LinkedStore) => Promise<void>;
    /**
     * The rows' words: `load` under "Load a dashboard" ("From a Tilez Hub"), `add` under
     * "Add storage", which names the place itself (the owner, 2026-11-06: "From a …" was confusing there).
     */
    wording?: 'load' | 'add';
}

const WORDS: Record<'load' | 'add', Record<PlaceKind, { title: string; detail: string }>> = {
    load: {
        hub: { title: 'From a Tilez Hub', detail: 'In your home' },
        cloud: { title: 'From the cloud (Tilez Cloud)', detail: 'Dashboards you keep in Tilez Cloud' },
        url: { title: 'From a web address', detail: 'A dashboard file on a website, read-only' },
    },
    add: {
        hub: { title: 'A Tilez Hub', detail: 'In your home' },
        cloud: { title: 'Tilez Cloud', detail: 'Your dashboards in the cloud, for all your devices' },
        url: { title: 'A web address', detail: 'A dashboard file on a website, read-only' },
    },
};

export function PlaceChoices({ shell, kinds, onLinked, wording = 'load' }: PlaceChoicesProps) : ReactNode {
    const words = WORDS[wording];
    const [open, setOpen] = useState<PlaceKind>();
    /** The hub's address typed, rather than one found. */
    const [isTyping, setTyping] = useState(false);
    const [pairing, setPairing] = useState<Pairing>();
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    const looked = useFoundServers(shell);
    const found = looked.status === 'done' ? looked.servers : [];

    const run = async (what: string, action: () => Promise<void>) : Promise<void> => {
        setBusy(what);
        setError(undefined);

        try {
            await action();
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    const pair = (server: BrowsedService, way: { code: string } | { user: string; password: string }) : Promise<void> =>
        run(server.name, async () => {
            await pairOrSignIn(shell, server.txt.url ?? '', way);
            setPairing(undefined);
            await onLinked('casa');
        });

    /**
     * A found server: linked at once where it needs no code; otherwise its way in is asked for under
     * it. Asked of the server itself: its admin changes it while it runs (HP-6), and its announcement
     * may say what it was. The announcement where the server does not say.
     */
    const chooseServer = (server: BrowsedService) : Promise<void> =>
        run(server.name, async () => {
            const url = server.txt.url ?? '';
            const info = await readServerInfo(shell, url);

            if (info ? info.signIn.includes('open') : server.txt.pairing === 'open') {
                await pairOrSignIn(shell, url, { code: '' });
                await onLinked('casa');
                return;
            }

            setPairing({ server, way: info?.signIn.includes('password') === true ? 'password' : info?.signIn.includes('pin') === true ? 'pin' : 'code' });
        });

    const toggle = (kind: PlaceKind) : void => setOpen(open === kind ? undefined : kind);

    const hub = (
        <>
            <SettingsRow icon="server" tile title={words.hub.title} detail={words.hub.detail} onClick={() => toggle('hub')} isSelected={open === 'hub'} data-testid="load-hub" />
            {open === 'hub' ? (
                <Stack gap="2" p="4" bg="blackAlpha.400">
                    {found.map((server) => (
                        <Box key={server.name} borderWidth="1px" borderColor="casa.groupBorder" borderRadius="lg">
                            <SettingsRow icon="house" title={server.name} detail="Found in your home" onClick={() => void chooseServer(server)} end={busy === server.name ? <Spinner size="sm" /> : undefined} />
                            {pairing?.server.name === server.name ? <PairingFields pairing={pairing} isBusy={busy === server.name} onPair={(way) => void pair(server, way)} /> : null}
                        </Box>
                    ))}
                    {looked.status === 'looking' ? <Text color="fg.muted" fontSize="sm">Looking in your home…</Text> : null}
                    {looked.status !== 'looking' && found.length === 0 ? <Text color="fg.muted" fontSize="sm">None found in your home.</Text> : null}
                    {isTyping ? (
                        <Box borderWidth="1px" borderColor="casa.groupBorder" borderRadius="lg">
                            <PairServerForm shell={shell} onPaired={() => void run('typed', () => onLinked('casa'))} />
                        </Box>
                    ) : (
                        <Button variant="plain" size="sm" color="tilez.fg" alignSelf="flex-start" px="0" onClick={() => setTyping(true)}>
                            Type its address instead
                        </Button>
                    )}
                </Stack>
            ) : null}
        </>
    );

    const cloud = (
        <>
            <SettingsRow icon="cloud" tile title={words.cloud.title} detail={words.cloud.detail} onClick={() => toggle('cloud')} isSelected={open === 'cloud'} data-testid="load-cloud" />
            {open === 'cloud' ? (
                <Box p="4" bg="blackAlpha.400">
                    <CloudChoice shell={shell} purpose="load" onPaired={() => void run('cloud', () => onLinked('cloud'))} />
                </Box>
            ) : null}
        </>
    );

    const webAddress = (
        <>
            <SettingsRow icon="globe" tile title={words.url.title} detail={words.url.detail} onClick={() => toggle('url')} isSelected={open === 'url'} data-testid="load-url" />
            {open === 'url' ? (
                <Box bg="blackAlpha.400">
                    <WebAddressForm
                        shell={shell}
                        onAdded={(address) => void run('url', async () => {
                            await writeStoreSettings(shell, { ...(await readStoreSettings(shell)), url: address });
                            await onLinked('url');
                        })}
                    />
                </Box>
            ) : null}
        </>
    );

    const rowsOf: Record<PlaceKind, ReactNode> = { hub, cloud, url: webAddress };

    return (
        <Stack gap="4">
            {/* Two places, no file (the owner, 2026-11-05: "In a file" not at this point); the words to be settled later. */}
            <SettingsGroup>
                {kinds.map((kind) => (
                    <Fragment key={kind}>{rowsOf[kind]}</Fragment>
                ))}
            </SettingsGroup>
            {error ? <ChromeError text={error} /> : null}
        </Stack>
    );
}

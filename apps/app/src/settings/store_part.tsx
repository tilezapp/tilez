import { useEffect, useState, type ReactNode } from 'react';
import { Button, Field, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge, BrowsedService } from '@tilez/bridge';
import { describeServerInfo, deviceName, pairWithServer, readServerInfo, signInToServer, type ServerInfo, type ServerLink, type ServerStore } from '../data/casa_server.ts';
import { checkSourceUrl, fetchFromUrl, isUnencryptedUrl, parseOrThrow, DashboardError } from '../data/dashboard.ts';
import type { StoreKind } from '../data/stores.ts';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { CloudHomeForm } from './cloud_home_form.tsx';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';
import { TECHNICAL_FIELD } from '../forms/technical_field.ts';

// The pieces for linking a place (docs/specs/accounts-and-storage.md AS-2, AS-21): a Tilez Hub found
// or typed, paired with or signed in to; Tilez Cloud's form (Create or Join your home); a web address.
// Settings → Dashboard storage and the Load choices use them
// (storage_part.tsx, place_choices.tsx). In a browser, the hub that served the page is its only place (ST-6).

export const STORE_ICONS: Record<StoreKind, string> = { device: 'mobile-screen', casa: 'server', cloud: 'cloud', url: 'globe' };

function messageOf(error: unknown) : string {
    const issues = error instanceof DashboardError ? error.issues.map((issue) => `\n- ${issue}`).join('') : '';

    return `${error instanceof Error ? error.message : String(error)}${issues}`;
}

/** How long a typed address stays unchanged before the server there is asked what it is. */
const TYPING_MS = 600;

type Asked = { status: 'asking' } | { status: 'done'; info: ServerInfo | undefined } | { status: 'failed'; reason: string };

/**
 * What a Tilez Hub says it is and offers (`GET /api/server`, docs/specs/casa-server.md CS-3): the
 * one this device uses, or, while a server is added, the one at the address typed. Undefined while
 * there is nothing to ask.
 */
function useServerInfo(shell: Bridge, server: ServerLink | string | undefined) : Asked | undefined {
    const [asked, setAsked] = useState<Asked>();
    const key = typeof server === 'string' ? server.trim() : server?.kind;

    useEffect(() => {
        if (server === undefined || (typeof server === 'string' && !/^https?:\/\/[^/\s]+/i.test(server.trim()))) {
            setAsked(undefined);
            return;
        }

        let isCurrent = true;
        setAsked({ status: 'asking' });
        const timer = setTimeout(() => {
            readServerInfo(shell, server).then(
                (info) => isCurrent && setAsked({ status: 'done', info }),
                (error: unknown) => isCurrent && setAsked({ status: 'failed', reason: messageOf(error) }),
            );
        }, typeof server === 'string' ? TYPING_MS : 0);

        return () => {
            isCurrent = false;
            clearTimeout(timer);
        };
        // The server by its address or its kind of link, not the object.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shell, key]);

    return asked;
}

/** What a server is, for a row's detail. */
function describeAsked(asked: Asked | undefined) : string | undefined {
    switch (asked?.status) {
        case undefined:
            return undefined;
        case 'asking':
            return 'Looking for a hub there…';
        case 'failed':
            return 'No hub answers at this address.';
        case 'done':
            return asked.info ? describeServerInfo(asked.info) : 'A Tilez Hub older than this app';
    }
}

const hasNoBridge = (asked: Asked | undefined) : boolean => asked?.status === 'done' && asked.info !== undefined && !asked.info.offers.includes('bridge');

/** How long to look for Tilez Hubs on the network (ST-9); they answer within a second or two. */
const LOOK_MS = 3_000;

export type Looked = { status: 'looking' } | { status: 'done'; servers: BrowsedService[] } | { status: 'failed'; reason: string };

/**
 * Looks for the Tilez Hubs that announce themselves on the LAN (`_casa._tcp`, settings ST-9), each
 * with the address it gives (`url` in its TXT record). A new `attempt` looks again.
 */
export function useFoundServers(shell: Bridge, attempt = 0) : Looked {
    const [looked, setLooked] = useState<Looked>({ status: 'looking' });

    useEffect(() => {
        let isCurrent = true;
        setLooked({ status: 'looking' });
        shell.net.browse('_casa._tcp', { timeoutMs: LOOK_MS }).then(
            (services) => isCurrent && setLooked({ status: 'done', servers: services.filter((service) => typeof service.txt.url === 'string' && service.txt.url !== '') }),
            (error: unknown) => isCurrent && setLooked({ status: 'failed', reason: messageOf(error) }),
        );

        return () => {
            isCurrent = false;
        };
    }, [shell, attempt]);

    return looked;
}

/**
 * Pairs this device with the Tilez Hub at `url` by a code (empty where it pairs without one), or
 * signs in where it has users; as its Tilez Hub, or as Tilez Cloud (`store`).
 */
export async function pairOrSignIn(shell: Bridge, url: string, way: { code: string } | { user: string; password: string }, store: ServerStore = 'casa') : Promise<void> {
    const info = await shell.device.info();
    const device = deviceName(info);
    if ('user' in way) {
        await signInToServer(shell, url, way.user, way.password, device, store);
    } else {
        await pairWithServer(shell, url, way.code, device, store);
    }
}

/** Tilez Cloud's form: Create or Join your home (accounts-and-storage AS-14). */
export function CloudChoice({ shell, onPaired, purpose = 'keep', intro = true }: { shell: Bridge; onPaired: () => void; purpose?: 'load' | 'keep'; intro?: boolean }) : ReactNode {
    return <CloudHomeForm shell={shell} onIn={onPaired} purpose={purpose} intro={intro} />;
}

/**
 * Pairing with a Tilez Hub by its address typed and a code from it (the server's command line or its
 * admin page), or its PIN (`/api/server` says `pin`: hub-pairing.md HP-12); or, where a hub from
 * before 2026-11-13 has users (it says `password`), signing in. The hubs found on the network are
 * listed above it, not in it (place_choices.tsx; it listed them twice).
 */
export function PairServerForm({ shell, onPaired }: { shell: Bridge; onPaired: () => void }) : ReactNode {
    const [url, setUrl] = useState('');
    const [code, setCode] = useState('');
    const [user, setUser] = useState('');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const asked = useServerInfo(shell, url);
    const isOpen = asked?.status === 'done' && asked.info?.signIn.includes('open') === true;
    const signsIn = asked?.status === 'done' && asked.info?.signIn.includes('password') === true;
    const isPin = asked?.status === 'done' && asked.info?.signIn.includes('pin') === true;

    const pair = async () : Promise<void> => {
        setBusy(true);
        setError(undefined);
        try {
            await pairOrSignIn(shell, url, signsIn ? { user, password } : { code: isOpen ? '' : code });
            onPaired();
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Stack gap="3" p="4">
            <Field.Root>
                <Field.Label>Hub address</Field.Label>
                <Input type="url" {...TECHNICAL_FIELD} placeholder="http://192.168.1.10:8080" value={url} aria-label="Hub address" onChange={(event) => setUrl(event.target.value)} />
                {asked ? <Field.HelperText data-testid="server-info">{describeAsked(asked)}</Field.HelperText> : null}
            </Field.Root>
            {signsIn ? (
                <>
                    <Field.Root>
                        <Field.Label>Name</Field.Label>
                        <Input value={user} autoComplete="username" aria-label="Name" onChange={(event) => setUser(event.target.value)} />
                    </Field.Root>
                    <Field.Root>
                        <Field.Label>Password</Field.Label>
                        <Input type="password" value={password} autoComplete="current-password" aria-label="Password" onChange={(event) => setPassword(event.target.value)} />
                        <Field.HelperText>Your name and password on this hub. The password isn't kept on this device.</Field.HelperText>
                    </Field.Root>
                </>
            ) : isOpen ? (
                <ChromeNote status="info" text="This hub lets you in without a code." />
            ) : isPin ? (
                <Field.Root>
                    <Field.Label>PIN</Field.Label>
                    <Input placeholder="123456" inputMode="numeric" value={code} aria-label="PIN" onChange={(event) => setCode(event.target.value)} />
                    <Field.HelperText>The hub's PIN, from whoever runs it. A one-time code works too.</Field.HelperText>
                </Field.Root>
            ) : (
                <Field.Root>
                    <Field.Label>Code</Field.Label>
                    <Input placeholder="ABCD-EFGH" value={code} aria-label="Code" onChange={(event) => setCode(event.target.value)} />
                    <Field.HelperText>
                        Ask whoever runs the hub. They make one on its admin page, under Browsers and apps.
                    </Field.HelperText>
                </Field.Root>
            )}
            <Button colorPalette="tilez" alignSelf="flex-start" disabled={url.trim() === '' || (signsIn && (user.trim() === '' || password === ''))} loading={busy} onClick={() => void pair()}>
                {signsIn ? 'Sign in' : 'Join'}
            </Button>
            {error ? <ChromeError text={error} /> : null}
        </Stack>
    );
}

/** A web address that serves a dashboard file, checked before it is kept. */
export function WebAddressForm({ shell, onAdded }: { shell: Bridge; onAdded: (address: { url: string; authorization?: string }) => void }) : ReactNode {
    const [url, setUrl] = useState('');
    const [authorization, setAuthorization] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();

    const problem = url.trim() === '' ? undefined : checkSourceUrl(url);
    const address = { url: url.trim(), ...(authorization.trim() !== '' ? { authorization: authorization.trim() } : {}) };

    const add = async () : Promise<void> => {
        setBusy(true);
        setError(undefined);
        try {
            parseOrThrow(await fetchFromUrl(shell, address), `at ${address.url}`);
            onAdded(address);
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Stack gap="3" p="4">
            <Field.Root invalid={problem !== undefined}>
                <Field.Label>Address</Field.Label>
                <Input type="url" {...TECHNICAL_FIELD} placeholder="https://example.com/my-dashboard.json" value={url} data-testid="source-url" onChange={(event) => setUrl(event.target.value)} />
                <Field.ErrorText>{problem}</Field.ErrorText>
            </Field.Root>
            <Field.Root>
                <Field.Label>Authorization header</Field.Label>
                <Input type="password" autoComplete="off" value={authorization} data-testid="source-authorization" onChange={(event) => setAuthorization(event.target.value)} />
                <Field.HelperText>Only if the site asks for one, such as "Bearer …". Kept on this device only.</Field.HelperText>
            </Field.Root>
            {problem === undefined && url.trim() !== '' && isUnencryptedUrl(url) ? (
                <ChromeNote status="warning" text="This address isn't secure (http://). Others on the network could read the dashboard's passwords." />
            ) : null}
            <Button colorPalette="tilez" alignSelf="flex-start" disabled={url.trim() === '' || problem !== undefined} loading={busy} onClick={() => void add()}>
                Add
            </Button>
            {error ? <ChromeError text={error} /> : null}
        </Stack>
    );
}

/**
 * In a browser that a Tilez Hub served, its only place is that hub (settings ST-6), with what it is.
 * The apps have Settings → Dashboard storage instead (storage_part.tsx, accounts-and-storage AS-21).
 */
export function StorePart({ shell }: { shell: Bridge; onChanged: () => void }) : ReactNode {
    const asked = useServerInfo(shell, { kind: 'page' });

    return (
        <SettingsGroup
            note={`In a browser, dashboards are kept on the hub this page comes from.${hasNoBridge(asked) ? " This hub can't reach the devices in your home, so dashboards shown here can't control them." : ''}`}
        >
            <SettingsRow icon={STORE_ICONS.casa} title="Tilez Hub" detail={location.host} isCurrent />
            {asked ? <SettingsRow title="Version" detail={describeAsked(asked)} data-testid="server-info" /> : null}
        </SettingsGroup>
    );
}
